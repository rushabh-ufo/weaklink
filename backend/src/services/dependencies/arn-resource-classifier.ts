import { DependencyTargetType } from '../../models/dependency.model';

export interface ClassifiedResource {
  targetType: DependencyTargetType;
  /** Normalized to resource-level identity — e.g. an S3 object-key suffix or a DynamoDB GSI suffix is stripped. */
  normalizedArn: string;
}

function hasWildcard(value: string): boolean {
  return value.includes('*') || value.includes('?');
}

/**
 * Classifies an ARN into one of the outbound dependency target types this
 * module supports, normalizing it down to the identity of the resource
 * itself (stripping S3 object-key suffixes, DynamoDB index suffixes, Lambda
 * version/alias qualifiers, etc.) so the same resource granted via several
 * different statements collapses into one dependency record.
 *
 * Returns `undefined` for ARNs of unsupported services, or for ARNs whose
 * resource segment is wildcarded (e.g. `table/*`) — a wildcard doesn't
 * identify a specific resource, so it isn't reported as a dependency.
 */
export function classifyResourceArn(rawArn: string): ClassifiedResource | undefined {
  if (!rawArn.startsWith('arn:aws:')) {
    return undefined;
  }
  const parts = rawArn.split(':');
  if (parts.length < 6) {
    return undefined;
  }
  const service = parts[2];
  const region = parts[3];
  const account = parts[4];
  const resourcePart = parts.slice(5).join(':');
  const build = (resource: string): string => `arn:aws:${service}:${region}:${account}:${resource}`;

  switch (service) {
    case 'dynamodb': {
      const streamMatch = resourcePart.match(/^table\/([^/]+)\/stream\//);
      if (streamMatch) {
        return hasWildcard(streamMatch[1])
          ? undefined
          : { targetType: 'DYNAMODB_STREAMS', normalizedArn: rawArn };
      }
      const tableMatch = resourcePart.match(/^table\/([^/]+)/);
      if (!tableMatch || hasWildcard(tableMatch[1])) {
        return undefined;
      }
      return { targetType: 'DYNAMODB', normalizedArn: build(`table/${tableMatch[1]}`) };
    }
    case 's3': {
      const bucket = resourcePart.split('/')[0];
      if (!bucket || hasWildcard(bucket)) {
        return undefined;
      }
      return { targetType: 'S3', normalizedArn: `arn:aws:s3:::${bucket}` };
    }
    case 'sqs': {
      if (!resourcePart || hasWildcard(resourcePart)) {
        return undefined;
      }
      return { targetType: 'SQS', normalizedArn: build(resourcePart) };
    }
    case 'sns': {
      const topic = resourcePart.split(':')[0];
      if (!topic || hasWildcard(topic)) {
        return undefined;
      }
      return { targetType: 'SNS', normalizedArn: build(topic) };
    }
    case 'lambda': {
      const match = resourcePart.match(/^function:([^:]+)/);
      if (!match || hasWildcard(match[1])) {
        return undefined;
      }
      return { targetType: 'LAMBDA', normalizedArn: build(`function:${match[1]}`) };
    }
    case 'states': {
      const match = resourcePart.match(/^stateMachine:([^:]+)/);
      if (!match || hasWildcard(match[1])) {
        return undefined;
      }
      return { targetType: 'STEP_FUNCTIONS', normalizedArn: build(`stateMachine:${match[1]}`) };
    }
    case 'events': {
      if (!resourcePart || hasWildcard(resourcePart)) {
        return undefined;
      }
      return { targetType: 'EVENTBRIDGE', normalizedArn: build(resourcePart) };
    }
    case 'kinesis': {
      const match = resourcePart.match(/^stream\/([^/]+)/);
      if (!match || hasWildcard(match[1])) {
        return undefined;
      }
      return { targetType: 'KINESIS', normalizedArn: build(`stream/${match[1]}`) };
    }
    case 'secretsmanager': {
      const match = resourcePart.match(/^secret:([^:]+)/);
      if (!match || hasWildcard(match[1])) {
        return undefined;
      }
      return { targetType: 'SECRETS_MANAGER', normalizedArn: build(`secret:${match[1]}`) };
    }
    case 'ssm': {
      const match = resourcePart.match(/^parameter\/(.+)/);
      if (!match || hasWildcard(match[1])) {
        return undefined;
      }
      return { targetType: 'SSM_PARAMETER', normalizedArn: build(`parameter/${match[1]}`) };
    }
    default:
      return undefined;
  }
}

const SQS_QUEUE_URL_PATTERN = /^https:\/\/sqs\.([a-z0-9-]+)\.amazonaws\.com\/(\d+)\/([^/?]+)/i;
const S3_VIRTUAL_HOSTED_URL_PATTERN = /^https:\/\/([a-z0-9][a-z0-9.-]*[a-z0-9])\.s3[.-][a-z0-9-]*\.amazonaws\.com\//i;
const S3_PATH_STYLE_URL_PATTERN = /^https:\/\/s3[.-][a-z0-9-]*\.amazonaws\.com\/([a-z0-9][a-z0-9.-]*[a-z0-9])\//i;

export interface ClassifiedResourceReference extends ClassifiedResource {
  matchType: 'arn' | 'url';
}

/**
 * As `classifyResourceArn`, but also recognizes a small set of non-ARN
 * resource references that are just as unambiguous as an ARN — currently
 * SQS queue URLs and S3 virtual-hosted/path-style URLs. Bare resource names
 * (e.g. a plain table or bucket name with no ARN/URL wrapper) are
 * deliberately not matched here — that pattern is too ambiguous to assert
 * with any confidence.
 */
export function classifyResourceReference(value: string): ClassifiedResourceReference | undefined {
  const arnMatch = classifyResourceArn(value);
  if (arnMatch) {
    return { ...arnMatch, matchType: 'arn' };
  }

  const sqsMatch = value.match(SQS_QUEUE_URL_PATTERN);
  if (sqsMatch) {
    const [, region, account, queueName] = sqsMatch;
    return {
      targetType: 'SQS',
      normalizedArn: `arn:aws:sqs:${region}:${account}:${queueName}`,
      matchType: 'url',
    };
  }

  const virtualHostedMatch = value.match(S3_VIRTUAL_HOSTED_URL_PATTERN);
  if (virtualHostedMatch) {
    return { targetType: 'S3', normalizedArn: `arn:aws:s3:::${virtualHostedMatch[1]}`, matchType: 'url' };
  }

  const pathStyleMatch = value.match(S3_PATH_STYLE_URL_PATTERN);
  if (pathStyleMatch) {
    return { targetType: 'S3', normalizedArn: `arn:aws:s3:::${pathStyleMatch[1]}`, matchType: 'url' };
  }

  return undefined;
}
