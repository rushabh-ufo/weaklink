import { EventBridgeClient, DescribeRuleCommand, ListTargetsByRuleCommand } from '@aws-sdk/client-eventbridge';
import { EventBridgeTriggerResolver } from '../../../../src/services/triggers/eventbridge-trigger.resolver';
import { TriggerResolverContext } from '../../../../src/services/triggers/trigger-resolver';

function mockEventBridgeClient(sendImpl: (command: unknown) => unknown) {
  const client = new EventBridgeClient({ region: 'us-east-1' });
  jest.spyOn(client, 'send').mockImplementation(sendImpl as never);
  return client;
}

const FUNCTION_ARN = 'arn:aws:lambda:us-east-1:123456789012:function:my-fn';

function contextWithRuleGrant(ruleArn: string): TriggerResolverContext {
  return {
    functionArn: FUNCTION_ARN,
    functionName: 'my-fn',
    policyGrants: [{ principalService: 'events.amazonaws.com', sourceArn: ruleArn }],
  };
}

describe('EventBridgeTriggerResolver', () => {
  it('parses the default-event-bus rule ARN and enriches with schedule + target detail', async () => {
    const client = mockEventBridgeClient((command) => {
      if (command instanceof DescribeRuleCommand) {
        expect(command.input).toMatchObject({ Name: 'my-rule', EventBusName: 'default' });
        return Promise.resolve({ ScheduleExpression: 'rate(5 minutes)', State: 'ENABLED' });
      }
      if (command instanceof ListTargetsByRuleCommand) {
        return Promise.resolve({
          Targets: [{ Id: '1', Arn: FUNCTION_ARN, RetryPolicy: { MaximumRetryAttempts: 3 } }],
        });
      }
      throw new Error('unexpected command');
    });

    const resolver = new EventBridgeTriggerResolver(client);
    const [record] = await resolver.resolveTriggers(
      contextWithRuleGrant('arn:aws:events:us-east-1:123456789012:rule/my-rule'),
    );

    expect(record).toMatchObject({
      targetType: 'EVENTBRIDGE',
      relationshipType: 'RULE_TARGET',
      discoveryMethods: ['RESOURCE_POLICY'],
    });
    expect(record.metadata).toMatchObject({
      ruleName: 'my-rule',
      eventBusName: 'default',
      scheduleExpression: 'rate(5 minutes)',
      ruleState: 'ENABLED',
      retryPolicy: { MaximumRetryAttempts: 3 },
    });
  });

  it('parses a custom event bus rule ARN', async () => {
    const client = mockEventBridgeClient((command) => {
      if (command instanceof DescribeRuleCommand) {
        expect(command.input).toMatchObject({ Name: 'my-rule', EventBusName: 'my-bus' });
        return Promise.resolve({ EventPattern: '{"source":["custom"]}' });
      }
      return Promise.resolve({ Targets: [] });
    });

    const resolver = new EventBridgeTriggerResolver(client);
    const [record] = await resolver.resolveTriggers(
      contextWithRuleGrant('arn:aws:events:us-east-1:123456789012:rule/my-bus/my-rule'),
    );

    expect(record.metadata?.eventBusName).toBe('my-bus');
    expect(record.metadata?.eventPattern).toBe('{"source":["custom"]}');
  });

  it('falls back gracefully when DescribeRule fails', async () => {
    const client = mockEventBridgeClient(() => Promise.reject(new Error('AccessDenied')));
    const resolver = new EventBridgeTriggerResolver(client);

    const [record] = await resolver.resolveTriggers(
      contextWithRuleGrant('arn:aws:events:us-east-1:123456789012:rule/my-rule'),
    );

    expect(record.targetId).toBe('arn:aws:events:us-east-1:123456789012:rule/my-rule');
    expect(record.metadata?.enriched).toBe(false);
  });
});
