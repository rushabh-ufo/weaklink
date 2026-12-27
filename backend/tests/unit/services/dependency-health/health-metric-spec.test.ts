import { DEPENDENCY_HEALTH_SPECS, findHealthSpec } from '../../../../src/services/dependency-health/health-metric-spec';

function spec(targetType: string) {
  const found = findHealthSpec(targetType as never);
  if (!found) {
    throw new Error(`No spec for ${targetType}`);
  }
  return found;
}

describe('findHealthSpec', () => {
  it('returns undefined for a target type with no defined health spec', () => {
    expect(findHealthSpec('S3')).toBeUndefined();
    expect(findHealthSpec('SNS')).toBeUndefined();
    expect(findHealthSpec('EVENTBRIDGE')).toBeUndefined();
  });

  it('covers exactly the five requested target types', () => {
    expect(DEPENDENCY_HEALTH_SPECS.map((s) => s.targetType).sort()).toEqual(
      ['API_GATEWAY', 'DYNAMODB', 'LAMBDA', 'SQS', 'STEP_FUNCTIONS'].sort(),
    );
  });
});

describe('SQS spec', () => {
  const sqs = spec('SQS');

  it('requests ApproximateNumberOfMessagesVisible and ApproximateAgeOfOldestMessage', () => {
    expect(sqs.metrics).toEqual([
      { name: 'ApproximateNumberOfMessagesVisible', stat: 'Maximum' },
      { name: 'ApproximateAgeOfOldestMessage', stat: 'Maximum' },
    ]);
  });

  it('extracts the queue name as the QueueName dimension', () => {
    expect(sqs.resolveDimensions('arn:aws:sqs:us-east-1:123456789012:my-queue')).toEqual([
      { name: 'QueueName', value: 'my-queue' },
    ]);
    expect(sqs.resolveRegion('arn:aws:sqs:us-east-1:123456789012:my-queue')).toBe('us-east-1');
  });

  it('cannot resolve a wildcarded synthetic ARN', () => {
    expect(sqs.resolveDimensions('arn:aws:sqs:*:*:my-queue')).toBeUndefined();
    expect(sqs.resolveRegion('arn:aws:sqs:*:*:my-queue')).toBeUndefined();
  });
});

describe('DynamoDB spec', () => {
  const dynamodb = spec('DYNAMODB');

  it('requests ThrottledRequests and SystemErrors', () => {
    expect(dynamodb.metrics).toEqual([
      { name: 'ThrottledRequests', stat: 'Sum' },
      { name: 'SystemErrors', stat: 'Sum' },
    ]);
  });

  it('extracts the table name as the TableName dimension', () => {
    expect(dynamodb.resolveDimensions('arn:aws:dynamodb:us-east-1:123456789012:table/Orders')).toEqual([
      { name: 'TableName', value: 'Orders' },
    ]);
  });

  it('does not resolve a stream ARN as a table dimension', () => {
    expect(
      dynamodb.resolveDimensions('arn:aws:dynamodb:us-east-1:123456789012:table/Orders/stream/2024-01-01'),
    ).toBeUndefined();
  });
});

describe('API Gateway spec', () => {
  const apiGateway = spec('API_GATEWAY');

  it('requests 4XXError, 5XXError, and Latency', () => {
    expect(apiGateway.metrics).toEqual([
      { name: '4XXError', stat: 'Sum' },
      { name: '5XXError', stat: 'Sum' },
      { name: 'Latency', stat: 'Average' },
    ]);
  });

  it('extracts ApiId and Stage dimensions from an execute-api ARN', () => {
    expect(
      apiGateway.resolveDimensions('arn:aws:execute-api:us-east-1:123456789012:abc123/prod/POST/orders'),
    ).toEqual([
      { name: 'ApiId', value: 'abc123' },
      { name: 'Stage', value: 'prod' },
    ]);
    expect(apiGateway.resolveRegion('arn:aws:execute-api:us-east-1:123456789012:abc123/prod/POST/orders')).toBe(
      'us-east-1',
    );
  });

  it('cannot resolve a wildcarded stage', () => {
    expect(apiGateway.resolveDimensions('arn:aws:execute-api:us-east-1:123456789012:abc123/*/*')).toBeUndefined();
  });
});

describe('Lambda (dependency) spec', () => {
  const lambda = spec('LAMBDA');

  it('requests Errors and Throttles', () => {
    expect(lambda.metrics).toEqual([
      { name: 'Errors', stat: 'Sum' },
      { name: 'Throttles', stat: 'Sum' },
    ]);
  });

  it('extracts the function name as the FunctionName dimension', () => {
    expect(lambda.resolveDimensions('arn:aws:lambda:us-east-1:123456789012:function:other-fn')).toEqual([
      { name: 'FunctionName', value: 'other-fn' },
    ]);
  });
});

describe('Step Functions spec', () => {
  const stepFunctions = spec('STEP_FUNCTIONS');

  it('requests ExecutionsFailed and ExecutionsTimedOut', () => {
    expect(stepFunctions.metrics).toEqual([
      { name: 'ExecutionsFailed', stat: 'Sum' },
      { name: 'ExecutionsTimedOut', stat: 'Sum' },
    ]);
  });

  it('uses the full state machine ARN as the StateMachineArn dimension value', () => {
    const arn = 'arn:aws:states:us-east-1:123456789012:stateMachine:MyWorkflow';
    expect(stepFunctions.resolveDimensions(arn)).toEqual([{ name: 'StateMachineArn', value: arn }]);
  });
});
