import {
  classifyResourceArn,
  classifyResourceReference,
} from '../../../../src/services/dependencies/arn-resource-classifier';

describe('classifyResourceArn', () => {
  it('classifies a DynamoDB table ARN and strips a GSI suffix', () => {
    expect(classifyResourceArn('arn:aws:dynamodb:us-east-1:123456789012:table/Orders/index/ByCustomer')).toEqual({
      targetType: 'DYNAMODB',
      normalizedArn: 'arn:aws:dynamodb:us-east-1:123456789012:table/Orders',
    });
  });

  it('classifies a DynamoDB Streams ARN distinctly from a table ARN', () => {
    const arn = 'arn:aws:dynamodb:us-east-1:123456789012:table/Orders/stream/2024-01-01T00:00:00.000';
    expect(classifyResourceArn(arn)).toEqual({ targetType: 'DYNAMODB_STREAMS', normalizedArn: arn });
  });

  it('classifies an S3 ARN and strips any object-key suffix', () => {
    expect(classifyResourceArn('arn:aws:s3:::my-bucket/uploads/*')).toEqual({
      targetType: 'S3',
      normalizedArn: 'arn:aws:s3:::my-bucket',
    });
  });

  it('classifies SQS, SNS, Lambda, Step Functions, EventBridge, Kinesis, Secrets Manager, and SSM', () => {
    expect(classifyResourceArn('arn:aws:sqs:us-east-1:123456789012:my-queue')).toMatchObject({ targetType: 'SQS' });
    expect(classifyResourceArn('arn:aws:sns:us-east-1:123456789012:my-topic')).toMatchObject({ targetType: 'SNS' });
    expect(classifyResourceArn('arn:aws:lambda:us-east-1:123456789012:function:other-fn')).toMatchObject({
      targetType: 'LAMBDA',
      normalizedArn: 'arn:aws:lambda:us-east-1:123456789012:function:other-fn',
    });
    expect(classifyResourceArn('arn:aws:states:us-east-1:123456789012:stateMachine:my-workflow')).toMatchObject({
      targetType: 'STEP_FUNCTIONS',
    });
    expect(classifyResourceArn('arn:aws:events:us-east-1:123456789012:event-bus/my-bus')).toMatchObject({
      targetType: 'EVENTBRIDGE',
    });
    expect(classifyResourceArn('arn:aws:kinesis:us-east-1:123456789012:stream/my-stream')).toMatchObject({
      targetType: 'KINESIS',
    });
    expect(
      classifyResourceArn('arn:aws:secretsmanager:us-east-1:123456789012:secret:prod/db-AbCdEf'),
    ).toMatchObject({ targetType: 'SECRETS_MANAGER' });
    expect(classifyResourceArn('arn:aws:ssm:us-east-1:123456789012:parameter/prod/db-password')).toMatchObject({
      targetType: 'SSM_PARAMETER',
    });
  });

  it('strips a Lambda function version/alias qualifier', () => {
    expect(classifyResourceArn('arn:aws:lambda:us-east-1:123456789012:function:other-fn:v3')).toEqual({
      targetType: 'LAMBDA',
      normalizedArn: 'arn:aws:lambda:us-east-1:123456789012:function:other-fn',
    });
  });

  it('returns undefined for a wildcarded resource segment', () => {
    expect(classifyResourceArn('arn:aws:dynamodb:us-east-1:123456789012:table/*')).toBeUndefined();
    expect(classifyResourceArn('arn:aws:s3:::*')).toBeUndefined();
  });

  it('returns undefined for an unsupported service', () => {
    expect(classifyResourceArn('arn:aws:ec2:us-east-1:123456789012:instance/i-abc123')).toBeUndefined();
  });

  it('returns undefined for a non-ARN string', () => {
    expect(classifyResourceArn('not-an-arn')).toBeUndefined();
  });
});

describe('classifyResourceReference', () => {
  it('recognizes an SQS queue URL', () => {
    expect(classifyResourceReference('https://sqs.us-east-1.amazonaws.com/123456789012/my-queue')).toEqual({
      targetType: 'SQS',
      normalizedArn: 'arn:aws:sqs:us-east-1:123456789012:my-queue',
      matchType: 'url',
    });
  });

  it('recognizes a virtual-hosted-style S3 URL', () => {
    expect(classifyResourceReference('https://my-bucket.s3.us-east-1.amazonaws.com/key.csv')).toEqual({
      targetType: 'S3',
      normalizedArn: 'arn:aws:s3:::my-bucket',
      matchType: 'url',
    });
  });

  it('recognizes a path-style S3 URL', () => {
    expect(classifyResourceReference('https://s3.us-east-1.amazonaws.com/my-bucket/key.csv')).toEqual({
      targetType: 'S3',
      normalizedArn: 'arn:aws:s3:::my-bucket',
      matchType: 'url',
    });
  });

  it('falls back to ARN classification when not a recognized URL', () => {
    expect(classifyResourceReference('arn:aws:sns:us-east-1:123456789012:my-topic')).toMatchObject({
      matchType: 'arn',
      targetType: 'SNS',
    });
  });

  it('does not match a bare, non-ARN, non-URL value', () => {
    expect(classifyResourceReference('my-plain-bucket-name')).toBeUndefined();
    expect(classifyResourceReference('production')).toBeUndefined();
  });
});
