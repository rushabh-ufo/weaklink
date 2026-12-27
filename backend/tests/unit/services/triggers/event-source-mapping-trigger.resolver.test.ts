import { LambdaClient, ListEventSourceMappingsCommand } from '@aws-sdk/client-lambda';
import { EventSourceMappingTriggerResolver } from '../../../../src/services/triggers/event-source-mapping-trigger.resolver';

function mockLambdaClient(sendImpl: (command: unknown) => unknown) {
  const client = new LambdaClient({ region: 'us-east-1' });
  jest.spyOn(client, 'send').mockImplementation(sendImpl as never);
  return client;
}

describe('EventSourceMappingTriggerResolver', () => {
  it('classifies SQS, Kinesis, DynamoDB Streams, Amazon MQ, and MSK event sources', async () => {
    const client = mockLambdaClient((command) => {
      if (command instanceof ListEventSourceMappingsCommand) {
        return Promise.resolve({
          EventSourceMappings: [
            { EventSourceArn: 'arn:aws:sqs:us-east-1:123456789012:my-queue', UUID: '1', State: 'Enabled', BatchSize: 10 },
            { EventSourceArn: 'arn:aws:kinesis:us-east-1:123456789012:stream/my-stream', UUID: '2' },
            {
              EventSourceArn: 'arn:aws:dynamodb:us-east-1:123456789012:table/my-table/stream/2024-01-01T00:00:00.000',
              UUID: '3',
            },
            { EventSourceArn: 'arn:aws:mq:us-east-1:123456789012:broker:my-broker:b-1234', UUID: '4', Queues: ['q1'] },
            { EventSourceArn: 'arn:aws:kafka:us-east-1:123456789012:cluster/my-cluster/abc', UUID: '5', Topics: ['t1'] },
          ],
        });
      }
      throw new Error('unexpected command');
    });

    const resolver = new EventSourceMappingTriggerResolver(client);
    const records = await resolver.resolveTriggers({
      functionArn: 'arn:aws:lambda:us-east-1:123456789012:function:my-fn',
      functionName: 'my-fn',
      policyGrants: [],
    });

    expect(records.map((r) => r.targetType)).toEqual(['SQS', 'KINESIS', 'DYNAMODB_STREAMS', 'AMAZON_MQ', 'MSK']);
    records.forEach((record) => {
      expect(record.direction).toBe('INBOUND_TRIGGER');
      expect(record.confidence).toBe('HIGH');
      expect(record.discoveryMethods).toEqual(['EVENT_SOURCE_MAPPING']);
      expect(record.relationshipType).toBe('EVENT_SOURCE_MAPPING');
    });
    expect(records[3].metadata?.queues).toEqual(['q1']);
    expect(records[4].metadata?.topics).toEqual(['t1']);
  });

  it('includes configuration metadata such as batch size and state', async () => {
    const client = mockLambdaClient(() =>
      Promise.resolve({
        EventSourceMappings: [
          {
            EventSourceArn: 'arn:aws:sqs:us-east-1:123456789012:my-queue',
            UUID: 'abc-123',
            State: 'Enabled',
            BatchSize: 5,
            MaximumBatchingWindowInSeconds: 2,
          },
        ],
      }),
    );

    const resolver = new EventSourceMappingTriggerResolver(client);
    const [record] = await resolver.resolveTriggers({
      functionArn: 'arn:aws:lambda:us-east-1:123456789012:function:my-fn',
      functionName: 'my-fn',
      policyGrants: [],
    });

    expect(record.metadata).toMatchObject({
      uuid: 'abc-123',
      state: 'Enabled',
      batchSize: 5,
      maximumBatchingWindowInSeconds: 2,
    });
  });

  it('skips mappings with no EventSourceArn (e.g. self-managed Kafka) without failing', async () => {
    const client = mockLambdaClient(() =>
      Promise.resolve({ EventSourceMappings: [{ UUID: 'no-arn', SelfManagedEventSource: {} }] }),
    );

    const resolver = new EventSourceMappingTriggerResolver(client);
    const records = await resolver.resolveTriggers({
      functionArn: 'arn:aws:lambda:us-east-1:123456789012:function:my-fn',
      functionName: 'my-fn',
      policyGrants: [],
    });

    expect(records).toEqual([]);
  });

  it('returns an empty array and does not throw when ListEventSourceMappings fails', async () => {
    const client = mockLambdaClient(() => Promise.reject(new Error('AccessDeniedException')));

    const resolver = new EventSourceMappingTriggerResolver(client);
    const records = await resolver.resolveTriggers({
      functionArn: 'arn:aws:lambda:us-east-1:123456789012:function:my-fn',
      functionName: 'my-fn',
      policyGrants: [],
    });

    expect(records).toEqual([]);
  });
});
