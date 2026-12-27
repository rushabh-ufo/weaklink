import { detectDependenciesInSource } from '../../../../src/services/dependencies/source-code-pattern-detector';

describe('detectDependenciesInSource', () => {
  it('detects an AWS SDK v3 S3 client with a literal bucket name', () => {
    const source = `
      import { S3Client, GetObjectCommand } from '@aws-sdk/client-s3';
      const s3 = new S3Client({});
      await s3.send(new GetObjectCommand({ Bucket: 'my-uploads-bucket', Key: 'file.csv' }));
    `;

    const records = detectDependenciesInSource(source, 'handler.ts');

    expect(records).toEqual([
      {
        targetType: 'S3',
        targetId: 'arn:aws:s3:::my-uploads-bucket',
        direction: 'OUTBOUND_CALL',
        confidence: 'MEDIUM',
        discoveryMethods: ['SOURCE_CODE'],
        metadata: { sourceFile: 'handler.ts', parameter: 'Bucket' },
      },
    ]);
  });

  it('detects a legacy AWS SDK v2 DynamoDB DocumentClient with a table name', () => {
    const source = `
      const AWS = require('aws-sdk');
      const doc = new AWS.DynamoDB.DocumentClient();
      await doc.get({ TableName: 'Orders', Key: { id: '123' } }).promise();
    `;

    const records = detectDependenciesInSource(source, 'app.js');

    expect(records).toHaveLength(1);
    expect(records[0]).toMatchObject({
      targetType: 'DYNAMODB',
      targetId: 'arn:aws:dynamodb:*:*:table/Orders',
      discoveryMethods: ['SOURCE_CODE'],
    });
  });

  it('detects Python boto3 usage, distinguishing EventBridge\'s "events" service id', () => {
    const source = `
import boto3
client = boto3.client('events')
client.put_events(Entries=[{'EventBusName': 'orders-bus', 'Source': 'my-app'}])
    `;

    const records = detectDependenciesInSource(source, 'handler.py');

    expect(records).toHaveLength(1);
    expect(records[0]).toMatchObject({
      targetType: 'EVENTBRIDGE',
      targetId: 'arn:aws:events:*:*:event-bus/orders-bus',
    });
  });

  it('detects Step Functions using the camelCase stateMachineArn parameter', () => {
    const source = `
      const sfn = new AWS.StepFunctions();
      await sfn.startExecution({ stateMachineArn: 'arn:aws:states:us-east-1:123456789012:stateMachine:MyWorkflow' }).promise();
    `;

    const records = detectDependenciesInSource(source, 'index.js');

    expect(records).toEqual([
      {
        targetType: 'STEP_FUNCTIONS',
        targetId: 'arn:aws:states:us-east-1:123456789012:stateMachine:MyWorkflow',
        direction: 'OUTBOUND_CALL',
        confidence: 'MEDIUM',
        discoveryMethods: ['SOURCE_CODE'],
        metadata: { sourceFile: 'index.js', parameter: 'stateMachineArn' },
      },
    ]);
  });

  it('resolves an SQS queue URL literal to its ARN form', () => {
    const source = `
      const sqs = new SQSClient({});
      await sqs.send(new SendMessageCommand({ QueueUrl: 'https://sqs.us-east-1.amazonaws.com/123456789012/my-queue', MessageBody: 'x' }));
    `;

    const records = detectDependenciesInSource(source, 'worker.ts');

    expect(records[0].targetId).toBe('arn:aws:sqs:us-east-1:123456789012:my-queue');
  });

  it('detects Secrets Manager and SSM Parameter Store usage', () => {
    const source = `
      const sm = new SecretsManagerClient({});
      await sm.send(new GetSecretValueCommand({ SecretId: 'prod/db-credentials' }));
      const ssm = new SSMClient({});
      await ssm.send(new GetParameterCommand({ Name: '/prod/feature-flag' }));
    `;

    const records = detectDependenciesInSource(source, 'config.ts');

    expect(records.find((r) => r.targetType === 'SECRETS_MANAGER')?.targetId).toBe(
      'arn:aws:secretsmanager:*:*:secret:prod/db-credentials',
    );
    expect(records.find((r) => r.targetType === 'SSM_PARAMETER')?.targetId).toBe(
      'arn:aws:ssm:*:*:parameter/prod/feature-flag',
    );
  });

  it('does not report a resource for an SDK client with no accompanying literal parameter', () => {
    const source = `
      const s3 = new S3Client({});
      const bucket = process.env.BUCKET_NAME;
      await s3.send(new GetObjectCommand({ Bucket: bucket, Key: 'file.csv' }));
    `;

    expect(detectDependenciesInSource(source, 'handler.ts')).toEqual([]);
  });

  it('ignores a param literal when no matching SDK client marker is present in the file', () => {
    const source = `const config = { TableName: 'Orders' };`;
    expect(detectDependenciesInSource(source, 'config.ts')).toEqual([]);
  });

  it('skips a literal that looks like an unresolved template interpolation', () => {
    const source = `
      const s3 = new S3Client({});
      const cmd = new GetObjectCommand({ Bucket: 'my-bucket-\${env}' });
    `;
    expect(detectDependenciesInSource(source, 'handler.ts')).toEqual([]);
  });

  it('de-duplicates multiple occurrences of the same literal within one file at the caller level (list is not itself deduped)', () => {
    const source = `
      const s3 = new S3Client({});
      await s3.send(new GetObjectCommand({ Bucket: 'my-bucket' }));
      await s3.send(new PutObjectCommand({ Bucket: 'my-bucket' }));
    `;
    // The pure detector intentionally reports every match; de-duplication across a whole
    // package happens one layer up, in SourceCodeDependencyResolver.
    expect(detectDependenciesInSource(source, 'handler.ts')).toHaveLength(2);
  });
});
