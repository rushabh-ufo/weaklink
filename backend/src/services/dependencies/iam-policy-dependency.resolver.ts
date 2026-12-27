import {
  IAMClient,
  ListRolePoliciesCommand,
  GetRolePolicyCommand,
  ListAttachedRolePoliciesCommand,
  GetPolicyCommand,
  GetPolicyVersionCommand,
} from '@aws-sdk/client-iam';
import { DependencyRecord } from '../../models/dependency.model';
import { OutboundDependencyResolver, OutboundResolverContext } from './outbound-dependency-resolver';
import { classifyResourceArn } from './arn-resource-classifier';
import { parseAllowStatements, AllowStatement } from './iam-policy-parser';
import { logger } from '../../utils/logger';
import { targetEnvironmentCredentials } from '../../utils/target-environment-credentials';

const ROLE_ARN_PATTERN = /^arn:aws:iam::\d+:role\/(.+)$/;

/**
 * Infers outbound dependencies from the function's execution role's IAM
 * policies (inline + attached managed) — spec FR-DEP-4. A `Resource` ARN
 * granted in an `Allow` statement only proves the function is *permitted* to
 * touch that resource, never that it actually does, so every record this
 * resolver produces starts at LOW confidence; `DependencyDiscoveryService`
 * may raise it if corroborated by another discovery method.
 */
export class IamPolicyDependencyResolver implements OutboundDependencyResolver {
  constructor(private readonly client: IAMClient = new IAMClient({ credentials: targetEnvironmentCredentials() })) {}

  async resolveDependencies(context: OutboundResolverContext): Promise<DependencyRecord[]> {
    const roleName = this.extractRoleName(context.executionRoleArn);
    if (!roleName) {
      logger.warn('Could not parse role name from execution role ARN', {
        executionRoleArn: context.executionRoleArn,
      });
      return [];
    }

    const [inlineStatements, managedStatements] = await Promise.all([
      this.collectInlinePolicyStatements(roleName),
      this.collectManagedPolicyStatements(roleName),
    ]);

    return [...inlineStatements, ...managedStatements].flatMap((statement) =>
      this.toDependencyRecords(statement),
    );
  }

  private extractRoleName(roleArn: string): string | undefined {
    return roleArn.match(ROLE_ARN_PATTERN)?.[1];
  }

  private toDependencyRecords(statement: AllowStatement): DependencyRecord[] {
    const records: DependencyRecord[] = [];
    for (const resource of statement.resources) {
      const classification = classifyResourceArn(resource);
      if (!classification) {
        continue;
      }
      records.push({
        targetType: classification.targetType,
        targetId: classification.normalizedArn,
        direction: 'OUTBOUND_CALL',
        confidence: 'LOW',
        discoveryMethods: ['IAM_PERMISSION'],
        metadata: { statementSid: statement.sid, actions: statement.actions },
      });
    }
    return records;
  }

  private async collectInlinePolicyStatements(roleName: string): Promise<AllowStatement[]> {
    try {
      const { PolicyNames = [] } = await this.client.send(new ListRolePoliciesCommand({ RoleName: roleName }));
      const perPolicy = await Promise.all(
        PolicyNames.map((policyName) => this.fetchInlinePolicyStatements(roleName, policyName)),
      );
      return perPolicy.flat();
    } catch (error) {
      logger.warn('Failed to list inline role policies', {
        roleName,
        error: error instanceof Error ? error.message : String(error),
      });
      return [];
    }
  }

  private async fetchInlinePolicyStatements(roleName: string, policyName: string): Promise<AllowStatement[]> {
    try {
      const response = await this.client.send(new GetRolePolicyCommand({ RoleName: roleName, PolicyName: policyName }));
      return parseAllowStatements(response.PolicyDocument);
    } catch (error) {
      logger.warn('Failed to fetch inline role policy', {
        roleName,
        policyName,
        error: error instanceof Error ? error.message : String(error),
      });
      return [];
    }
  }

  private async collectManagedPolicyStatements(roleName: string): Promise<AllowStatement[]> {
    try {
      const { AttachedPolicies = [] } = await this.client.send(
        new ListAttachedRolePoliciesCommand({ RoleName: roleName }),
      );
      const perPolicy = await Promise.all(
        AttachedPolicies.filter((policy) => policy.PolicyArn).map((policy) =>
          this.fetchManagedPolicyStatements(policy.PolicyArn as string),
        ),
      );
      return perPolicy.flat();
    } catch (error) {
      logger.warn('Failed to list attached managed policies', {
        roleName,
        error: error instanceof Error ? error.message : String(error),
      });
      return [];
    }
  }

  private async fetchManagedPolicyStatements(policyArn: string): Promise<AllowStatement[]> {
    try {
      const policyMeta = await this.client.send(new GetPolicyCommand({ PolicyArn: policyArn }));
      const versionId = policyMeta.Policy?.DefaultVersionId;
      if (!versionId) {
        return [];
      }
      const version = await this.client.send(
        new GetPolicyVersionCommand({ PolicyArn: policyArn, VersionId: versionId }),
      );
      return parseAllowStatements(version.PolicyVersion?.Document);
    } catch (error) {
      logger.warn('Failed to fetch managed policy document', {
        policyArn,
        error: error instanceof Error ? error.message : String(error),
      });
      return [];
    }
  }
}
