import { S3Client, GetBucketNotificationConfigurationCommand } from '@aws-sdk/client-s3';
import { DependencyRecord } from '../../models/dependency.model';
import { TriggerResolver, TriggerResolverContext, ResourcePolicyGrant } from './trigger-resolver';
import { logger } from '../../utils/logger';
import { targetEnvironmentCredentials } from '../../utils/target-environment-credentials';

const S3_SERVICE_PRINCIPAL = 's3.amazonaws.com';

/**
 * Resolves S3 → Lambda triggers. S3 has no per-function "list my notification
 * targets" API, so the bucket is identified from the function's resource
 * policy (the SourceArn condition S3 attaches when a bucket notification is
 * created), then enriched — where practical — with the bucket's own
 * notification configuration for the specific event types/filters.
 */
export class S3TriggerResolver implements TriggerResolver {
  constructor(private readonly client: S3Client = new S3Client({ credentials: targetEnvironmentCredentials() })) {}

  async resolveTriggers(context: TriggerResolverContext): Promise<DependencyRecord[]> {
    const grants = context.policyGrants.filter(
      (grant) => grant.principalService === S3_SERVICE_PRINCIPAL && grant.sourceArn,
    );
    return Promise.all(grants.map((grant) => this.toDependencyRecord(grant, context.functionArn)));
  }

  private async toDependencyRecord(
    grant: ResourcePolicyGrant,
    functionArn: string,
  ): Promise<DependencyRecord> {
    const bucketArn = grant.sourceArn as string;
    const bucketName = bucketArn.split(':::')[1];
    const metadata: Record<string, unknown> = {};
    if (grant.sourceAccount) {
      metadata.sourceAccount = grant.sourceAccount;
    }

    if (bucketName) {
      await this.enrichWithNotificationConfig(bucketName, functionArn, metadata);
    }

    return {
      targetType: 'S3',
      targetId: bucketArn,
      direction: 'INBOUND_TRIGGER',
      confidence: 'HIGH',
      discoveryMethods: ['RESOURCE_POLICY'],
      relationshipType: 'BUCKET_NOTIFICATION',
      metadata,
    };
  }

  private async enrichWithNotificationConfig(
    bucketName: string,
    functionArn: string,
    metadata: Record<string, unknown>,
  ): Promise<void> {
    try {
      const notification = await this.client.send(
        new GetBucketNotificationConfigurationCommand({ Bucket: bucketName }),
      );
      const matching = (notification.LambdaFunctionConfigurations ?? []).find(
        (config) => config.LambdaFunctionArn === functionArn,
      );
      if (matching) {
        metadata.notificationId = matching.Id;
        metadata.events = matching.Events;
        if (matching.Filter?.Key?.FilterRules?.length) {
          metadata.filterRules = matching.Filter.Key.FilterRules;
        }
      } else {
        metadata.enriched = false;
        metadata.reason = 'No matching LambdaFunctionConfigurations entry found on the bucket';
      }
    } catch (error) {
      // Best-effort: the permission alone already confirms the relationship exists.
      logger.warn('Could not enrich S3 trigger with bucket notification config', {
        bucketName,
        functionArn,
        error: error instanceof Error ? error.message : String(error),
      });
      metadata.enriched = false;
      metadata.reason = error instanceof Error ? error.message : String(error);
    }
  }
}
