import { DependencyTargetType } from '../../models/dependency.model';

export interface DimensionValue {
  name: string;
  value: string;
}

export interface HealthMetricDefinition {
  name: string;
  stat: string;
}

export interface DependencyHealthTypeSpec {
  targetType: DependencyTargetType;
  namespace: string;
  metrics: HealthMetricDefinition[];
  /**
   * Extracts the CloudWatch dimension(s) identifying this specific resource
   * from its ARN. Returns `undefined` when the ARN doesn't carry enough
   * information to query CloudWatch with (e.g. a wildcarded region/account
   * in a synthetic ARN built from a low-confidence, code-derived reference) —
   * callers must treat that as "cannot query", not attempt a lookup.
   */
  resolveDimensions: (targetId: string) => DimensionValue[] | undefined;
  /** Extracts the AWS region to query from the ARN; undefined if unknowable (e.g. wildcarded). */
  resolveRegion: (targetId: string) => string | undefined;
}

interface ParsedArn {
  region: string;
  account: string;
  resource: string;
}

function hasWildcard(value: string): boolean {
  return value.includes('*') || value.includes('?');
}

function parseArn(arn: string): ParsedArn | undefined {
  if (!arn.startsWith('arn:aws:')) {
    return undefined;
  }
  const parts = arn.split(':');
  if (parts.length < 6) {
    return undefined;
  }
  return { region: parts[3], account: parts[4], resource: parts.slice(5).join(':') };
}

function regionFromStandardArn(targetId: string): string | undefined {
  const parsed = parseArn(targetId);
  if (!parsed || hasWildcard(parsed.region)) {
    return undefined;
  }
  return parsed.region;
}

/**
 * Health signals are implemented only "where meaningful" (per the task) —
 * currently the five services with well-known, broadly useful CloudWatch
 * health metrics. Adding another target type later is: add one entry here.
 */
export const DEPENDENCY_HEALTH_SPECS: DependencyHealthTypeSpec[] = [
  {
    targetType: 'SQS',
    namespace: 'AWS/SQS',
    metrics: [
      { name: 'ApproximateNumberOfMessagesVisible', stat: 'Maximum' },
      { name: 'ApproximateAgeOfOldestMessage', stat: 'Maximum' },
    ],
    resolveRegion: regionFromStandardArn,
    resolveDimensions: (targetId) => {
      const parsed = parseArn(targetId);
      if (!parsed || hasWildcard(parsed.region) || hasWildcard(parsed.resource) || !parsed.resource) {
        return undefined;
      }
      return [{ name: 'QueueName', value: parsed.resource }];
    },
  },
  {
    targetType: 'DYNAMODB',
    namespace: 'AWS/DynamoDB',
    metrics: [
      { name: 'ThrottledRequests', stat: 'Sum' },
      { name: 'SystemErrors', stat: 'Sum' },
    ],
    resolveRegion: regionFromStandardArn,
    resolveDimensions: (targetId) => {
      const parsed = parseArn(targetId);
      if (!parsed || hasWildcard(parsed.region)) {
        return undefined;
      }
      const match = parsed.resource.match(/^table\/([^/]+)$/);
      if (!match || hasWildcard(match[1])) {
        return undefined;
      }
      return [{ name: 'TableName', value: match[1] }];
    },
  },
  {
    targetType: 'API_GATEWAY',
    namespace: 'AWS/ApiGateway',
    metrics: [
      { name: '4XXError', stat: 'Sum' },
      { name: '5XXError', stat: 'Sum' },
      { name: 'Latency', stat: 'Average' },
    ],
    // execute-api ARNs have no separate account segment gap like most services — parse directly.
    resolveRegion: (targetId) => {
      const match = targetId.match(/^arn:aws:execute-api:([^:]+):/);
      return match && !hasWildcard(match[1]) ? match[1] : undefined;
    },
    resolveDimensions: (targetId) => {
      const match = targetId.match(/^arn:aws:execute-api:([^:]+):([^:]+):([a-z0-9]+)\/([^/]+)/i);
      if (!match) {
        return undefined;
      }
      const [, region, , apiId, stage] = match;
      if (hasWildcard(region) || hasWildcard(apiId) || hasWildcard(stage)) {
        return undefined;
      }
      return [
        { name: 'ApiId', value: apiId },
        { name: 'Stage', value: stage },
      ];
    },
  },
  {
    targetType: 'LAMBDA',
    namespace: 'AWS/Lambda',
    metrics: [
      { name: 'Errors', stat: 'Sum' },
      { name: 'Throttles', stat: 'Sum' },
    ],
    resolveRegion: regionFromStandardArn,
    resolveDimensions: (targetId) => {
      const parsed = parseArn(targetId);
      if (!parsed || hasWildcard(parsed.region)) {
        return undefined;
      }
      const match = parsed.resource.match(/^function:([^:]+)/);
      if (!match || hasWildcard(match[1])) {
        return undefined;
      }
      return [{ name: 'FunctionName', value: match[1] }];
    },
  },
  {
    targetType: 'STEP_FUNCTIONS',
    namespace: 'AWS/States',
    metrics: [
      { name: 'ExecutionsFailed', stat: 'Sum' },
      { name: 'ExecutionsTimedOut', stat: 'Sum' },
    ],
    resolveRegion: regionFromStandardArn,
    resolveDimensions: (targetId) => {
      const parsed = parseArn(targetId);
      if (!parsed || hasWildcard(parsed.region) || !/^stateMachine:[^:]+$/.test(parsed.resource)) {
        return undefined;
      }
      // Step Functions' CloudWatch dimension value is the full state machine ARN, not just its name.
      return [{ name: 'StateMachineArn', value: targetId }];
    },
  },
];

export function findHealthSpec(targetType: DependencyTargetType): DependencyHealthTypeSpec | undefined {
  return DEPENDENCY_HEALTH_SPECS.find((spec) => spec.targetType === targetType);
}
