import { EnvVarPatternDependencyResolver } from '../../../../src/services/dependencies/env-var-pattern-dependency.resolver';
import { OutboundResolverContext } from '../../../../src/services/dependencies/outbound-dependency-resolver';

function context(environmentVariables: Record<string, string>): OutboundResolverContext {
  return {
    functionArn: 'arn:aws:lambda:us-east-1:123456789012:function:my-fn',
    functionName: 'my-fn',
    executionRoleArn: 'arn:aws:iam::123456789012:role/my-fn-role',
    environmentVariables,
    codeSizeBytes: 1024,
    packageType: 'Zip',
  };
}

describe('EnvVarPatternDependencyResolver', () => {
  const resolver = new EnvVarPatternDependencyResolver();

  it('detects an ARN-format dependency and records the source variable key', async () => {
    const records = await resolver.resolveDependencies(
      context({ ORDERS_TABLE_ARN: 'arn:aws:dynamodb:us-east-1:123456789012:table/Orders' }),
    );

    expect(records).toEqual([
      {
        targetType: 'DYNAMODB',
        targetId: 'arn:aws:dynamodb:us-east-1:123456789012:table/Orders',
        direction: 'OUTBOUND_CALL',
        confidence: 'MEDIUM',
        discoveryMethods: ['ENV_VAR_PATTERN'],
        metadata: { environmentVariableKey: 'ORDERS_TABLE_ARN', matchType: 'arn' },
      },
    ]);
  });

  it('detects a Secrets Manager ARN even when the key name looks secret-like', async () => {
    const records = await resolver.resolveDependencies(
      context({ DB_CREDENTIALS_SECRET_ARN: 'arn:aws:secretsmanager:us-east-1:123456789012:secret:prod-db-AbC123' }),
    );

    expect(records).toHaveLength(1);
    expect(records[0].targetType).toBe('SECRETS_MANAGER');
  });

  it('detects an SQS queue URL', async () => {
    const records = await resolver.resolveDependencies(
      context({ QUEUE_URL: 'https://sqs.us-east-1.amazonaws.com/123456789012/my-queue' }),
    );

    expect(records[0]).toMatchObject({
      targetType: 'SQS',
      targetId: 'arn:aws:sqs:us-east-1:123456789012:my-queue',
    });
  });

  it('ignores variables whose value does not match any known pattern', async () => {
    const records = await resolver.resolveDependencies(
      context({ STAGE: 'prod', LOG_LEVEL: 'INFO', PLAIN_NAME: 'my-bucket' }),
    );

    expect(records).toEqual([]);
  });

  it('ignores empty values', async () => {
    const records = await resolver.resolveDependencies(context({ EMPTY: '' }));
    expect(records).toEqual([]);
  });

  it('reports multiple independent dependencies from different variables', async () => {
    const records = await resolver.resolveDependencies(
      context({
        TABLE_ARN: 'arn:aws:dynamodb:us-east-1:123456789012:table/Orders',
        TOPIC_ARN: 'arn:aws:sns:us-east-1:123456789012:my-topic',
      }),
    );

    expect(records).toHaveLength(2);
    expect(records.map((r) => r.targetType).sort()).toEqual(['DYNAMODB', 'SNS']);
  });
});
