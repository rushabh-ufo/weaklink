import { S3Client, GetBucketNotificationConfigurationCommand } from '@aws-sdk/client-s3';
import { S3TriggerResolver } from '../../../../src/services/triggers/s3-trigger.resolver';
import { TriggerResolverContext } from '../../../../src/services/triggers/trigger-resolver';

function mockS3Client(sendImpl: (command: unknown) => unknown) {
  const client = new S3Client({ region: 'us-east-1' });
  jest.spyOn(client, 'send').mockImplementation(sendImpl as never);
  return client;
}

const FUNCTION_ARN = 'arn:aws:lambda:us-east-1:123456789012:function:my-fn';

function contextWithS3Grant(): TriggerResolverContext {
  return {
    functionArn: FUNCTION_ARN,
    functionName: 'my-fn',
    policyGrants: [
      {
        principalService: 's3.amazonaws.com',
        sourceArn: 'arn:aws:s3:::my-bucket',
        sourceAccount: '123456789012',
        action: 'lambda:InvokeFunction',
      },
    ],
  };
}

describe('S3TriggerResolver', () => {
  it('ignores grants from other service principals', async () => {
    const client = mockS3Client(() => Promise.resolve({}));
    const resolver = new S3TriggerResolver(client);

    const records = await resolver.resolveTriggers({
      functionArn: FUNCTION_ARN,
      functionName: 'my-fn',
      policyGrants: [{ principalService: 'sns.amazonaws.com', sourceArn: 'arn:aws:sns:...:topic' }],
    });

    expect(records).toEqual([]);
  });

  it('enriches with the matching bucket notification entry', async () => {
    const client = mockS3Client((command) => {
      if (command instanceof GetBucketNotificationConfigurationCommand) {
        return Promise.resolve({
          LambdaFunctionConfigurations: [
            {
              Id: 'notif-1',
              LambdaFunctionArn: FUNCTION_ARN,
              Events: ['s3:ObjectCreated:*'],
              Filter: { Key: { FilterRules: [{ Name: 'suffix', Value: '.csv' }] } },
            },
          ],
        });
      }
      throw new Error('unexpected command');
    });

    const resolver = new S3TriggerResolver(client);
    const [record] = await resolver.resolveTriggers(contextWithS3Grant());

    expect(record).toMatchObject({
      targetType: 'S3',
      targetId: 'arn:aws:s3:::my-bucket',
      direction: 'INBOUND_TRIGGER',
      confidence: 'HIGH',
      discoveryMethods: ['RESOURCE_POLICY'],
      relationshipType: 'BUCKET_NOTIFICATION',
    });
    expect(record.metadata?.events).toEqual(['s3:ObjectCreated:*']);
    expect(record.metadata?.notificationId).toBe('notif-1');
    expect(record.metadata?.filterRules).toEqual([{ Name: 'suffix', Value: '.csv' }]);
  });

  it('falls back to policy-derived metadata when the bucket call fails', async () => {
    const client = mockS3Client(() => Promise.reject(new Error('AccessDenied')));
    const resolver = new S3TriggerResolver(client);

    const [record] = await resolver.resolveTriggers(contextWithS3Grant());

    expect(record.targetId).toBe('arn:aws:s3:::my-bucket');
    expect(record.metadata?.enriched).toBe(false);
    expect(record.metadata?.sourceAccount).toBe('123456789012');
  });
});
