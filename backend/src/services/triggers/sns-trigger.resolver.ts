import { SNSClient, paginateListSubscriptionsByTopic, type Subscription } from '@aws-sdk/client-sns';
import { DependencyRecord } from '../../models/dependency.model';
import { TriggerResolver, TriggerResolverContext, ResourcePolicyGrant } from './trigger-resolver';
import { logger } from '../../utils/logger';
import { targetEnvironmentCredentials } from '../../utils/target-environment-credentials';

const SNS_SERVICE_PRINCIPAL = 'sns.amazonaws.com';
const PAGE_SIZE = 100;

/**
 * Resolves SNS → Lambda triggers. The topic is identified from the function's
 * resource policy (the SourceArn condition SNS attaches when a Lambda
 * subscription is created), then enriched with the specific subscription ARN
 * by listing the topic's subscriptions.
 */
export class SnsTriggerResolver implements TriggerResolver {
  constructor(private readonly client: SNSClient = new SNSClient({ credentials: targetEnvironmentCredentials() })) {}

  async resolveTriggers(context: TriggerResolverContext): Promise<DependencyRecord[]> {
    const grants = context.policyGrants.filter(
      (grant) => grant.principalService === SNS_SERVICE_PRINCIPAL && grant.sourceArn,
    );
    return Promise.all(grants.map((grant) => this.toDependencyRecord(grant, context.functionArn)));
  }

  private async toDependencyRecord(
    grant: ResourcePolicyGrant,
    functionArn: string,
  ): Promise<DependencyRecord> {
    const topicArn = grant.sourceArn as string;
    const metadata: Record<string, unknown> = {};
    if (grant.sourceAccount) {
      metadata.sourceAccount = grant.sourceAccount;
    }

    try {
      const subscriptions = await this.listSubscriptions(topicArn);
      const matching = subscriptions.find(
        (sub) => sub.Protocol === 'lambda' && sub.Endpoint === functionArn,
      );
      if (matching) {
        metadata.subscriptionArn = matching.SubscriptionArn;
      } else {
        metadata.enriched = false;
        metadata.reason = 'No matching lambda-protocol subscription found on the topic';
      }
    } catch (error) {
      logger.warn('Could not enrich SNS trigger with subscription detail', {
        topicArn,
        functionArn,
        error: error instanceof Error ? error.message : String(error),
      });
      metadata.enriched = false;
      metadata.reason = error instanceof Error ? error.message : String(error);
    }

    return {
      targetType: 'SNS',
      targetId: topicArn,
      direction: 'INBOUND_TRIGGER',
      confidence: 'HIGH',
      discoveryMethods: ['RESOURCE_POLICY'],
      relationshipType: 'TOPIC_SUBSCRIPTION',
      metadata,
    };
  }

  private async listSubscriptions(topicArn: string): Promise<Subscription[]> {
    const subscriptions: Subscription[] = [];
    const pages = paginateListSubscriptionsByTopic({ client: this.client, pageSize: PAGE_SIZE }, { TopicArn: topicArn });
    for await (const page of pages) {
      subscriptions.push(...(page.Subscriptions ?? []));
    }
    return subscriptions;
  }
}
