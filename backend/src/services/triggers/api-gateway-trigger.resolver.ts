import { APIGatewayClient, GetRestApiCommand } from '@aws-sdk/client-api-gateway';
import { DependencyRecord } from '../../models/dependency.model';
import { TriggerResolver, TriggerResolverContext, ResourcePolicyGrant } from './trigger-resolver';
import { logger } from '../../utils/logger';
import { targetEnvironmentCredentials } from '../../utils/target-environment-credentials';

const API_GATEWAY_SERVICE_PRINCIPAL = 'apigateway.amazonaws.com';
const EXECUTE_API_ARN_PATTERN = /^arn:aws:execute-api:([^:]+):([^:]+):([a-z0-9]+)\/([^/]+)\/([^/]+)\/?(.*)$/i;

interface ParsedExecuteApiArn {
  region: string;
  accountId: string;
  apiId: string;
  stage: string;
  method: string;
  resourcePath: string;
}

/**
 * Resolves API Gateway → Lambda triggers. The integration is identified from
 * the function's resource policy (the SourceArn condition API Gateway
 * attaches when a Lambda proxy integration is deployed) — the ARN itself
 * already encodes API id/stage/method/path, so no further call is required
 * for basic metadata. The API's friendly name is fetched where practical
 * (best-effort — this assumes a REST API; HTTP APIs (API Gateway v2) share
 * the same execute-api ARN format but aren't resolvable via this v1 client,
 * so that lookup is skipped gracefully rather than failing the trigger).
 */
export class ApiGatewayTriggerResolver implements TriggerResolver {
  constructor(private readonly client: APIGatewayClient = new APIGatewayClient({ credentials: targetEnvironmentCredentials() })) {}

  async resolveTriggers(context: TriggerResolverContext): Promise<DependencyRecord[]> {
    const grants = context.policyGrants.filter(
      (grant) => grant.principalService === API_GATEWAY_SERVICE_PRINCIPAL && grant.sourceArn,
    );
    return Promise.all(grants.map((grant) => this.toDependencyRecord(grant)));
  }

  private parseExecuteApiArn(arn: string): ParsedExecuteApiArn | undefined {
    const match = arn.match(EXECUTE_API_ARN_PATTERN);
    if (!match) {
      return undefined;
    }
    const [, region, accountId, apiId, stage, method, resourcePath] = match;
    return { region, accountId, apiId, stage, method, resourcePath: resourcePath || '/' };
  }

  private async toDependencyRecord(grant: ResourcePolicyGrant): Promise<DependencyRecord> {
    const arn = grant.sourceArn as string;
    const metadata: Record<string, unknown> = {};
    if (grant.sourceAccount) {
      metadata.sourceAccount = grant.sourceAccount;
    }

    const parsed = this.parseExecuteApiArn(arn);
    if (parsed) {
      metadata.apiId = parsed.apiId;
      metadata.stage = parsed.stage;
      metadata.method = parsed.method;
      metadata.resourcePath = parsed.resourcePath;
      await this.enrichWithApiName(parsed.apiId, metadata);
    }

    return {
      targetType: 'API_GATEWAY',
      targetId: arn,
      direction: 'INBOUND_TRIGGER',
      confidence: 'HIGH',
      discoveryMethods: ['RESOURCE_POLICY'],
      relationshipType: 'API_INTEGRATION',
      metadata,
    };
  }

  private async enrichWithApiName(apiId: string, metadata: Record<string, unknown>): Promise<void> {
    try {
      const api = await this.client.send(new GetRestApiCommand({ restApiId: apiId }));
      if (api.name) {
        metadata.apiName = api.name;
      }
    } catch (error) {
      // Best-effort only — most likely an HTTP API (v2) rather than a REST API (v1),
      // or a permissions gap. The ARN-derived metadata above is still valid either way.
      logger.warn('Could not enrich API Gateway trigger with API name (may be an HTTP API)', {
        apiId,
        error: error instanceof Error ? error.message : String(error),
      });
      metadata.enriched = false;
      metadata.reason = error instanceof Error ? error.message : String(error);
    }
  }
}
