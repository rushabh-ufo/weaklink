import { SNSClient, ListSubscriptionsByTopicCommand } from '@aws-sdk/client-sns';
import { SnsTriggerResolver } from '../../../../src/services/triggers/sns-trigger.resolver';
import { TriggerResolverContext } from '../../../../src/services/triggers/trigger-resolver';

function mockSnsClient(sendImpl: (command: unknown) => unknown) {
  const client = new SNSClient({ region: 'us-east-1' });
  jest.spyOn(client, 'send').mockImplementation(sendImpl as never);
  return client;
}

const FUNCTION_ARN = 'arn:aws:lambda:us-east-1:123456789012:function:my-fn';

function contextWithSnsGrant(): TriggerResolverContext {
  return {
    functionArn: FUNCTION_ARN,
    functionName: 'my-fn',
    policyGrants: [
      { principalService: 'sns.amazonaws.com', sourceArn: 'arn:aws:sns:us-east-1:123456789012:my-topic' },
    ],
  };
}

describe('SnsTriggerResolver', () => {
  it('finds the matching lambda subscription for the topic', async () => {
    const client = mockSnsClient((command) => {
      if (command instanceof ListSubscriptionsByTopicCommand) {
        return Promise.resolve({
          Subscriptions: [
            { Protocol: 'email', Endpoint: 'someone@example.com' },
            { Protocol: 'lambda', Endpoint: FUNCTION_ARN, SubscriptionArn: 'arn:aws:sns:...:sub-1' },
          ],
        });
      }
      throw new Error('unexpected command');
    });

    const resolver = new SnsTriggerResolver(client);
    const [record] = await resolver.resolveTriggers(contextWithSnsGrant());

    expect(record).toMatchObject({
      targetType: 'SNS',
      targetId: 'arn:aws:sns:us-east-1:123456789012:my-topic',
      relationshipType: 'TOPIC_SUBSCRIPTION',
      discoveryMethods: ['RESOURCE_POLICY'],
    });
    expect(record.metadata?.subscriptionArn).toBe('arn:aws:sns:...:sub-1');
  });

  it('marks unenriched when no matching subscription is found', async () => {
    const client = mockSnsClient(() => Promise.resolve({ Subscriptions: [] }));
    const resolver = new SnsTriggerResolver(client);

    const [record] = await resolver.resolveTriggers(contextWithSnsGrant());

    expect(record.metadata?.enriched).toBe(false);
  });

  it('does not throw when ListSubscriptionsByTopic fails', async () => {
    const client = mockSnsClient(() => Promise.reject(new Error('Throttled')));
    const resolver = new SnsTriggerResolver(client);

    const [record] = await resolver.resolveTriggers(contextWithSnsGrant());

    expect(record.targetId).toBe('arn:aws:sns:us-east-1:123456789012:my-topic');
    expect(record.metadata?.enriched).toBe(false);
  });
});
