export type DependencyTargetType =
  | 'S3'
  | 'DYNAMODB'
  | 'DYNAMODB_STREAMS'
  | 'SQS'
  | 'SNS'
  | 'EVENTBRIDGE'
  | 'API_GATEWAY'
  | 'STEP_FUNCTIONS'
  | 'KINESIS'
  | 'AMAZON_MQ'
  | 'MSK'
  | 'SECRETS_MANAGER'
  | 'SSM_PARAMETER'
  | 'LAMBDA'
  | 'OTHER';

export type DependencyDirection = 'INBOUND_TRIGGER' | 'OUTBOUND_CALL';

/**
 * How sure we are that this dependency is real:
 * - HIGH: confirmed by an AWS-managed configuration (an event source mapping,
 *   a resource policy grant, or an explicit invoke/failure destination) — or,
 *   for an outbound call, an IAM permission *and* a matching environment
 *   variable both pointing at the same resource.
 * - MEDIUM: a specific resource reference was found (e.g. an ARN in an
 *   environment variable, or an AWS SDK call site in the function's own
 *   source code) but nothing confirms it is actually invoked at runtime.
 * - LOW: inferred from IAM permissions alone. A permission only proves the
 *   function is *allowed* to touch the resource, never that it does.
 */
export type DependencyConfidence = 'HIGH' | 'MEDIUM' | 'LOW';

export type DependencyDiscoveryMethod =
  | 'EVENT_SOURCE_MAPPING'
  | 'RESOURCE_POLICY'
  | 'SERVICE_TRIGGER_CONFIG'
  | 'ENV_VAR_PATTERN'
  | 'IAM_PERMISSION'
  | 'EVENT_INVOKE_CONFIG'
  /** A static match against an AWS SDK call site in the function's deployment package — optional, disabled by default. */
  | 'SOURCE_CODE';

/**
 * A finer-grained description of *how* a source invokes/relates to the
 * function than `DependencyDiscoveryMethod` captures — e.g. distinguishing an
 * S3 bucket notification from an SNS subscription, even though both are
 * discovered via the same resource-policy method.
 */
export type TriggerRelationshipType =
  | 'EVENT_SOURCE_MAPPING'
  | 'BUCKET_NOTIFICATION'
  | 'TOPIC_SUBSCRIPTION'
  | 'RULE_TARGET'
  | 'API_INTEGRATION';

export interface DependencyRecord {
  targetType: DependencyTargetType;
  targetId: string;
  direction: DependencyDirection;
  confidence: DependencyConfidence;
  discoveryMethods: DependencyDiscoveryMethod[];
  /** Present for inbound triggers; omitted for dependency types not yet modeled this granularly. */
  relationshipType?: TriggerRelationshipType;
  /** Source-specific configuration detail (batch size, event types, schedule expression, etc.). */
  metadata?: Record<string, unknown>;
}
