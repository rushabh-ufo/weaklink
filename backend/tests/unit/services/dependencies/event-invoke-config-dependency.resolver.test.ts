import { LambdaClient, GetFunctionEventInvokeConfigCommand } from '@aws-sdk/client-lambda';
import { EventInvokeConfigDependencyResolver } from '../../../../src/services/dependencies/event-invoke-config-dependency.resolver';
import { OutboundResolverContext } from '../../../../src/services/dependencies/outbound-dependency-resolver';

function mockLambdaClient(sendImpl: (command: unknown) => unknown) {
  const client = new LambdaClient({ region: 'us-east-1' });
  jest.spyOn(client, 'send').mockImplementation(sendImpl as never);
  return client;
}

function baseContext(overrides: Partial<OutboundResolverContext> = {}): OutboundResolverContext {
  return {
    functionArn: 'arn:aws:lambda:us-east-1:123456789012:function:my-fn',
    functionName: 'my-fn',
    executionRoleArn: 'arn:aws:iam::123456789012:role/my-fn-role',
    environmentVariables: {},
    codeSizeBytes: 1024,
    packageType: 'Zip',
    ...overrides,
  };
}

describe('EventInvokeConfigDependencyResolver', () => {
  it('reports the dead-letter queue target as a HIGH-confidence dependency', async () => {
    const client = mockLambdaClient(() => {
      const error = new Error('none configured');
      error.name = 'ResourceNotFoundException';
      return Promise.reject(error);
    });

    const resolver = new EventInvokeConfigDependencyResolver(client);
    const records = await resolver.resolveDependencies(
      baseContext({ deadLetterConfig: { targetArn: 'arn:aws:sqs:us-east-1:123456789012:dlq' } }),
    );

    expect(records).toEqual([
      {
        targetType: 'SQS',
        targetId: 'arn:aws:sqs:us-east-1:123456789012:dlq',
        direction: 'OUTBOUND_CALL',
        confidence: 'HIGH',
        discoveryMethods: ['EVENT_INVOKE_CONFIG'],
        metadata: { evidenceSource: 'deadLetterConfig' },
      },
    ]);
  });

  it('reports on-success and on-failure destinations', async () => {
    const client = mockLambdaClient((command) => {
      if (command instanceof GetFunctionEventInvokeConfigCommand) {
        return Promise.resolve({
          DestinationConfig: {
            OnSuccess: { Destination: 'arn:aws:sns:us-east-1:123456789012:success-topic' },
            OnFailure: { Destination: 'arn:aws:sqs:us-east-1:123456789012:failure-queue' },
          },
        });
      }
      throw new Error('unexpected command');
    });

    const resolver = new EventInvokeConfigDependencyResolver(client);
    const records = await resolver.resolveDependencies(baseContext());

    expect(records).toHaveLength(2);
    expect(records.every((r) => r.confidence === 'HIGH')).toBe(true);
    expect(records.find((r) => r.metadata?.evidenceSource === 'onSuccessDestination')?.targetId).toBe(
      'arn:aws:sns:us-east-1:123456789012:success-topic',
    );
    expect(records.find((r) => r.metadata?.evidenceSource === 'onFailureDestination')?.targetId).toBe(
      'arn:aws:sqs:us-east-1:123456789012:failure-queue',
    );
  });

  it('returns an empty array when no destinations or DLQ are configured', async () => {
    const client = mockLambdaClient(() => {
      const error = new Error('none configured');
      error.name = 'ResourceNotFoundException';
      return Promise.reject(error);
    });

    const resolver = new EventInvokeConfigDependencyResolver(client);
    const records = await resolver.resolveDependencies(baseContext());

    expect(records).toEqual([]);
  });

  it('does not throw when GetFunctionEventInvokeConfig fails for a reason other than not-configured', async () => {
    const client = mockLambdaClient(() => Promise.reject(new Error('Throttled')));

    const resolver = new EventInvokeConfigDependencyResolver(client);
    const records = await resolver.resolveDependencies(baseContext());

    expect(records).toEqual([]);
  });
});
