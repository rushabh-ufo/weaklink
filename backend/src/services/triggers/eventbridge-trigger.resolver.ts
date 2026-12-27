import { EventBridgeClient, DescribeRuleCommand, ListTargetsByRuleCommand } from '@aws-sdk/client-eventbridge';
import { DependencyRecord } from '../../models/dependency.model';
import { TriggerResolver, TriggerResolverContext, ResourcePolicyGrant } from './trigger-resolver';
import { logger } from '../../utils/logger';
import { targetEnvironmentCredentials } from '../../utils/target-environment-credentials';

const EVENTBRIDGE_SERVICE_PRINCIPAL = 'events.amazonaws.com';
const RULE_ARN_PATTERN = /^arn:aws:events:[^:]+:[^:]+:rule\/(.+)$/;

interface ParsedRuleArn {
  ruleName: string;
  eventBusName: string;
}

/**
 * Resolves EventBridge → Lambda triggers. The rule is identified from the
 * function's resource policy (the SourceArn condition EventBridge attaches
 * when a rule target is created), then enriched with the rule's schedule/
 * pattern and this function's specific target configuration (retry policy,
 * DLQ, input transform).
 */
export class EventBridgeTriggerResolver implements TriggerResolver {
  constructor(private readonly client: EventBridgeClient = new EventBridgeClient({ credentials: targetEnvironmentCredentials() })) {}

  async resolveTriggers(context: TriggerResolverContext): Promise<DependencyRecord[]> {
    const grants = context.policyGrants.filter(
      (grant) => grant.principalService === EVENTBRIDGE_SERVICE_PRINCIPAL && grant.sourceArn,
    );
    return Promise.all(grants.map((grant) => this.toDependencyRecord(grant, context.functionArn)));
  }

  private parseRuleArn(ruleArn: string): ParsedRuleArn | undefined {
    const match = ruleArn.match(RULE_ARN_PATTERN);
    if (!match) {
      return undefined;
    }
    const segments = match[1].split('/');
    return segments.length === 1
      ? { ruleName: segments[0], eventBusName: 'default' }
      : { ruleName: segments[1], eventBusName: segments[0] };
  }

  private async toDependencyRecord(
    grant: ResourcePolicyGrant,
    functionArn: string,
  ): Promise<DependencyRecord> {
    const ruleArn = grant.sourceArn as string;
    const metadata: Record<string, unknown> = {};
    if (grant.sourceAccount) {
      metadata.sourceAccount = grant.sourceAccount;
    }

    const parsed = this.parseRuleArn(ruleArn);
    if (parsed) {
      metadata.ruleName = parsed.ruleName;
      metadata.eventBusName = parsed.eventBusName;
      await this.enrichWithRuleDetail(parsed, functionArn, metadata);
    }

    return {
      targetType: 'EVENTBRIDGE',
      targetId: ruleArn,
      direction: 'INBOUND_TRIGGER',
      confidence: 'HIGH',
      discoveryMethods: ['RESOURCE_POLICY'],
      relationshipType: 'RULE_TARGET',
      metadata,
    };
  }

  private async enrichWithRuleDetail(
    parsed: ParsedRuleArn,
    functionArn: string,
    metadata: Record<string, unknown>,
  ): Promise<void> {
    try {
      const rule = await this.client.send(
        new DescribeRuleCommand({ Name: parsed.ruleName, EventBusName: parsed.eventBusName }),
      );
      if (rule.ScheduleExpression) metadata.scheduleExpression = rule.ScheduleExpression;
      if (rule.EventPattern) metadata.eventPattern = rule.EventPattern;
      if (rule.State) metadata.ruleState = rule.State;

      const targets = await this.client.send(
        new ListTargetsByRuleCommand({ Rule: parsed.ruleName, EventBusName: parsed.eventBusName }),
      );
      const matchingTarget = (targets.Targets ?? []).find((target) => target.Arn === functionArn);
      if (matchingTarget) {
        if (matchingTarget.Input) metadata.targetInput = matchingTarget.Input;
        if (matchingTarget.InputPath) metadata.targetInputPath = matchingTarget.InputPath;
        if (matchingTarget.RetryPolicy) metadata.retryPolicy = matchingTarget.RetryPolicy;
        if (matchingTarget.DeadLetterConfig) metadata.targetDeadLetterConfig = matchingTarget.DeadLetterConfig;
      } else {
        metadata.enriched = false;
        metadata.reason = 'No matching target found on the rule';
      }
    } catch (error) {
      logger.warn('Could not enrich EventBridge trigger with rule/target detail', {
        ruleName: parsed.ruleName,
        functionArn,
        error: error instanceof Error ? error.message : String(error),
      });
      metadata.enriched = false;
      metadata.reason = error instanceof Error ? error.message : String(error);
    }
  }
}
