import { DependencyRecord, DependencyTargetType } from '../../models/dependency.model';

interface ResourceParamConfig {
  /** Parameter names to look for (both PascalCase JS/boto3 API names and any camelCase exceptions, e.g. Step Functions). */
  paramNames: string[];
  /** Builds a synthetic ARN from a statically-extracted literal. Region/account are unknowable from source alone, so they're wildcarded unless the literal was already a full ARN. */
  build: (literal: string) => string;
}

function arnOr(literal: string, build: (name: string) => string): string {
  return literal.startsWith('arn:aws:') ? literal : build(literal);
}

/**
 * One entry per detectable AWS SDK client. `markers` recognizes the client
 * being instantiated/imported (AWS SDK v3, the legacy v2 `AWS.*` namespace,
 * and Python's boto3 — boto3's service id for EventBridge is `events`, not
 * `eventbridge`, which is why that one looks different from the rest).
 */
const SDK_CLIENTS: Array<{ targetType: DependencyTargetType; markers: RegExp[]; resource: ResourceParamConfig }> = [
  {
    targetType: 'S3',
    markers: [/\bnew\s+S3Client\s*\(/, /\bnew\s+AWS\.S3\s*\(/, /@aws-sdk\/client-s3/, /boto3\.(?:client|resource)\(\s*['"]s3['"]/],
    resource: { paramNames: ['Bucket'], build: (v) => arnOr(v, (name) => `arn:aws:s3:::${name}`) },
  },
  {
    targetType: 'DYNAMODB',
    markers: [
      /\bnew\s+DynamoDB(?:Client|DocumentClient)?\s*\(/,
      /\bnew\s+AWS\.DynamoDB/,
      /@aws-sdk\/(?:client-dynamodb|lib-dynamodb)/,
      /boto3\.(?:client|resource)\(\s*['"]dynamodb['"]/,
    ],
    resource: { paramNames: ['TableName'], build: (v) => arnOr(v, (name) => `arn:aws:dynamodb:*:*:table/${name}`) },
  },
  {
    targetType: 'SQS',
    markers: [/\bnew\s+SQSClient\s*\(/, /\bnew\s+AWS\.SQS\s*\(/, /@aws-sdk\/client-sqs/, /boto3\.(?:client|resource)\(\s*['"]sqs['"]/],
    resource: {
      paramNames: ['QueueUrl', 'QueueName'],
      build: (v) => {
        const urlMatch = v.match(/^https:\/\/sqs\.([a-z0-9-]+)\.amazonaws\.com\/(\d+)\/([^/?]+)/i);
        if (urlMatch) {
          return `arn:aws:sqs:${urlMatch[1]}:${urlMatch[2]}:${urlMatch[3]}`;
        }
        return arnOr(v, (name) => `arn:aws:sqs:*:*:${name}`);
      },
    },
  },
  {
    targetType: 'SNS',
    markers: [/\bnew\s+SNSClient\s*\(/, /\bnew\s+AWS\.SNS\s*\(/, /@aws-sdk\/client-sns/, /boto3\.(?:client|resource)\(\s*['"]sns['"]/],
    resource: { paramNames: ['TopicArn'], build: (v) => arnOr(v, (name) => `arn:aws:sns:*:*:${name}`) },
  },
  {
    targetType: 'LAMBDA',
    markers: [/\bnew\s+LambdaClient\s*\(/, /\bnew\s+AWS\.Lambda\s*\(/, /@aws-sdk\/client-lambda/, /boto3\.(?:client|resource)\(\s*['"]lambda['"]/],
    resource: { paramNames: ['FunctionName'], build: (v) => arnOr(v, (name) => `arn:aws:lambda:*:*:function:${name}`) },
  },
  {
    targetType: 'STEP_FUNCTIONS',
    markers: [/\bnew\s+SFNClient\s*\(/, /\bnew\s+AWS\.StepFunctions/, /@aws-sdk\/client-sfn/, /boto3\.(?:client|resource)\(\s*['"]stepfunctions['"]/],
    resource: {
      paramNames: ['stateMachineArn', 'StateMachineArn'],
      build: (v) => arnOr(v, (name) => `arn:aws:states:*:*:stateMachine:${name}`),
    },
  },
  {
    targetType: 'EVENTBRIDGE',
    markers: [
      /\bnew\s+EventBridgeClient\s*\(/,
      /\bnew\s+AWS\.EventBridge/,
      /@aws-sdk\/client-eventbridge/,
      /boto3\.(?:client|resource)\(\s*['"]events['"]/, // boto3's service id for EventBridge is "events"
    ],
    resource: { paramNames: ['EventBusName'], build: (v) => arnOr(v, (name) => `arn:aws:events:*:*:event-bus/${name}`) },
  },
  {
    targetType: 'SECRETS_MANAGER',
    markers: [
      /\bnew\s+SecretsManagerClient\s*\(/,
      /\bnew\s+AWS\.SecretsManager/,
      /@aws-sdk\/client-secrets-manager/,
      /boto3\.(?:client|resource)\(\s*['"]secretsmanager['"]/,
    ],
    resource: { paramNames: ['SecretId'], build: (v) => arnOr(v, (name) => `arn:aws:secretsmanager:*:*:secret:${name}`) },
  },
  {
    targetType: 'SSM_PARAMETER',
    markers: [/\bnew\s+SSMClient\s*\(/, /\bnew\s+AWS\.SSM\s*\(/, /@aws-sdk\/client-ssm/, /boto3\.(?:client|resource)\(\s*['"]ssm['"]/],
    resource: {
      paramNames: ['Name'],
      build: (v) => arnOr(v, (name) => `arn:aws:ssm:*:*:parameter/${name.replace(/^\//, '')}`),
    },
  },
];

function isPlausibleLiteral(value: string): boolean {
  if (!value || value.trim() === '') {
    return false;
  }
  // Skip obvious non-literal / templated content that slipped through quoting (e.g. Python f-strings, shell-style interpolation).
  return !/[$%{}]/.test(value);
}

/**
 * Statically scans one source file's text for AWS SDK client usage and, where
 * possible, a concrete resource name passed alongside it (spec: "extract
 * resource names where they can be statically determined"). This is a
 * best-effort text heuristic, not an AST-based analysis: it does not
 * correlate a specific call site's parameters to a specific client instance —
 * it only asserts "this file mentions the {targetType} SDK, and separately
 * contains a `{paramName}: 'literal'` (or Python `paramName='literal'`)
 * assignment" and reports that pairing as one candidate dependency, capped at
 * MEDIUM confidence (see docs/dependency-discovery.md for why).
 */
export function detectDependenciesInSource(sourceText: string, sourceFile: string): DependencyRecord[] {
  const records: DependencyRecord[] = [];

  for (const client of SDK_CLIENTS) {
    const isUsed = client.markers.some((pattern) => pattern.test(sourceText));
    if (!isUsed) {
      continue;
    }

    for (const paramName of client.resource.paramNames) {
      // Matches both an unquoted key (JS object literal / Python kwarg, e.g. `Bucket: 'x'`,
      // `TableName='x'`) and a quoted dict key (Python dict literal, e.g. the entries in
      // boto3's `put_events(Entries=[{'EventBusName': 'x'}])`).
      const pattern = new RegExp(`["']?\\b${paramName}\\b["']?\\s*[:=]\\s*['"]([^'"]+)['"]`, 'g');
      let match: RegExpExecArray | null;
      while ((match = pattern.exec(sourceText)) !== null) {
        const literal = match[1];
        if (!isPlausibleLiteral(literal)) {
          continue;
        }
        records.push({
          targetType: client.targetType,
          targetId: client.resource.build(literal),
          direction: 'OUTBOUND_CALL',
          confidence: 'MEDIUM',
          discoveryMethods: ['SOURCE_CODE'],
          metadata: { sourceFile, parameter: paramName },
        });
      }
    }
  }

  return records;
}
