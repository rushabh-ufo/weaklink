import { LambdaFunctionConfig } from '../models/lambda-function.model';
import { DependencyRecord, DependencyTargetType } from '../models/dependency.model';
import { FunctionMetricsSummary } from '../models/lambda-metrics.model';
import { DependencyHealthMetric, DependencyHealthSnapshot } from '../models/dependency-health.model';
import { ResilienceAssessment, ResilienceControl } from '../models/resilience.model';

/**
 * Demo mode's fixed synthetic dataset — see docs/demo-mode.md. Every field
 * here is exactly what a *real* scan would have produced for the same
 * function: `LambdaFunctionConfig` (as `LambdaDiscoveryService` would have
 * fetched it), `DependencyRecord[]` (as `DependencyDiscoveryService` would
 * have resolved), `FunctionMetricsSummary` (as `CloudWatchService` would
 * have measured), `DependencyHealthSnapshot[]` (as `DependencyHealthService`
 * would have measured), and `ResilienceAssessment` (as
 * `ResilienceAnalyzerService` would have detected) — hand-authored instead
 * of fetched from AWS, but shaped identically, so `RiskEngineService.score()`
 * (the real, unmodified engine — see `services/risk-engine.service.ts`) can
 * run on it exactly as it would on real data. Nothing in this file computes
 * or hints at a risk score; every `expectedTier` comment below is a
 * *prediction*, checked against the real engine's actual output by
 * `tests/unit/demo/demo-fixtures.test.ts` — if that test ever fails, the
 * fixture (not the engine) is what's wrong.
 *
 * All ten functions live in one fixed account/region
 * (`123456789012`/`us-east-1`) baked into their ARNs, regardless of which
 * account/region a demo job is labeled with (`AnalysisJob.accountId`/
 * `.regions` still apply to the job record itself — see
 * `demo-services.ts`) — a demo dataset doesn't need to match the caller's
 * labels to be useful, the same way a flight simulator's practice airport
 * doesn't need to match the airline you actually fly.
 */

const ACCOUNT_ID = '123456789012';
const REGION = 'us-east-1';
const WINDOW_START = '2026-09-07T00:00:00.000Z';
const WINDOW_END = '2026-09-08T00:00:00.000Z';

function lambdaArn(name: string): string {
  return `arn:aws:lambda:${REGION}:${ACCOUNT_ID}:function:${name}`;
}

function roleArn(name: string): string {
  return `arn:aws:iam::${ACCOUNT_ID}:role/${name}`;
}

export interface DemoFunctionFixture {
  config: LambdaFunctionConfig;
  /** Both directions — inbound triggers and outbound calls, exactly as `DependencyDiscoveryService.resolveDependencies` would return. */
  dependencies: DependencyRecord[];
  metrics: FunctionMetricsSummary;
  dependencyHealth: DependencyHealthSnapshot[];
  resilience: ResilienceAssessment;
}

function config(overrides: Partial<LambdaFunctionConfig> & Pick<LambdaFunctionConfig, 'functionName'>): LambdaFunctionConfig {
  return {
    functionArn: lambdaArn(overrides.functionName),
    runtime: 'nodejs22.x',
    memorySizeMb: 256,
    timeoutSeconds: 10,
    lastModified: '2026-08-15T09:00:00.000+0000',
    architectures: ['arm64'],
    executionRoleArn: roleArn(`${overrides.functionName}-role`),
    codeSizeBytes: 2_500_000,
    packageType: 'Zip',
    environmentVariables: {},
    layerArns: [],
    fileSystemConfigs: [],
    tags: { app: 'demo-shop', managedBy: 'demo-mode' },
    ...overrides,
  };
}

function metrics(
  functionArn: string,
  functionName: string,
  opts: { invocations: number; errorRatePercent: number; throttleRatePercent: number; durationAvgMs: number; durationP95Ms: number },
): FunctionMetricsSummary {
  return {
    functionArn,
    functionName,
    windowStart: WINDOW_START,
    windowEnd: WINDOW_END,
    status: 'OK',
    hasInvocations: true,
    invocations: opts.invocations,
    errors: Math.round((opts.invocations * opts.errorRatePercent) / 100),
    throttles: Math.round((opts.invocations * opts.throttleRatePercent) / 100),
    errorRatePercent: opts.errorRatePercent,
    throttleRatePercent: opts.throttleRatePercent,
    durationAvgMs: opts.durationAvgMs,
    durationP95Ms: opts.durationP95Ms,
    concurrentExecutionsMax: Math.max(1, Math.round(opts.invocations / 2000)),
  };
}

function healthMetric(name: string, stat: string, value: number): DependencyHealthMetric {
  return { name, stat, value, status: 'OK' };
}

/** A healthy DynamoDB dependency: zero throttled requests, zero system errors this window. */
function healthyDynamoDb(targetId: string): DependencyHealthSnapshot {
  return {
    targetType: 'DYNAMODB',
    targetId,
    namespace: 'AWS/DynamoDB',
    windowStart: WINDOW_START,
    windowEnd: WINDOW_END,
    metrics: [healthMetric('ThrottledRequests', 'Sum', 0), healthMetric('SystemErrors', 'Sum', 0)],
  };
}

/** An unhealthy DynamoDB dependency: throttling occurred this window (threshold: >= 1). */
function unhealthyDynamoDb(targetId: string, throttledRequests: number): DependencyHealthSnapshot {
  return {
    targetType: 'DYNAMODB',
    targetId,
    namespace: 'AWS/DynamoDB',
    windowStart: WINDOW_START,
    windowEnd: WINDOW_END,
    metrics: [healthMetric('ThrottledRequests', 'Sum', throttledRequests), healthMetric('SystemErrors', 'Sum', 0)],
  };
}

function healthyLambdaDependency(targetId: string): DependencyHealthSnapshot {
  return {
    targetType: 'LAMBDA',
    targetId,
    namespace: 'AWS/Lambda',
    windowStart: WINDOW_START,
    windowEnd: WINDOW_END,
    metrics: [healthMetric('Errors', 'Sum', 0), healthMetric('Throttles', 'Sum', 0)],
  };
}

function unhealthyLambdaDependency(targetId: string, errors: number): DependencyHealthSnapshot {
  return {
    targetType: 'LAMBDA',
    targetId,
    namespace: 'AWS/Lambda',
    windowStart: WINDOW_START,
    windowEnd: WINDOW_END,
    metrics: [healthMetric('Errors', 'Sum', errors), healthMetric('Throttles', 'Sum', 0)],
  };
}

function healthySqs(targetId: string): DependencyHealthSnapshot {
  return {
    targetType: 'SQS',
    targetId,
    namespace: 'AWS/SQS',
    windowStart: WINDOW_START,
    windowEnd: WINDOW_END,
    metrics: [healthMetric('ApproximateNumberOfMessagesVisible', 'Maximum', 12), healthMetric('ApproximateAgeOfOldestMessage', 'Maximum', 8)],
  };
}

/** An unhealthy SQS dependency: a backlog old enough to breach the "stuck messages" threshold (>= 300s). */
function unhealthySqs(targetId: string, ageOfOldestMessageSeconds: number, messagesVisible: number): DependencyHealthSnapshot {
  return {
    targetType: 'SQS',
    targetId,
    namespace: 'AWS/SQS',
    windowStart: WINDOW_START,
    windowEnd: WINDOW_END,
    metrics: [
      healthMetric('ApproximateNumberOfMessagesVisible', 'Maximum', messagesVisible),
      healthMetric('ApproximateAgeOfOldestMessage', 'Maximum', ageOfOldestMessageSeconds),
    ],
  };
}

function control(category: ResilienceControl['category'], label: string, scope: string, evidence?: Record<string, unknown>): ResilienceControl {
  return { category, label, scope, evidence };
}

function apiGatewayTrigger(apiId: string, stage: string, method: string, path: string): DependencyRecord {
  return {
    targetType: 'API_GATEWAY',
    targetId: `arn:aws:execute-api:${REGION}:${ACCOUNT_ID}:${apiId}/${stage}/${method}${path}`,
    direction: 'INBOUND_TRIGGER',
    confidence: 'HIGH',
    discoveryMethods: ['RESOURCE_POLICY'],
    relationshipType: 'API_INTEGRATION',
  };
}

function s3Trigger(bucket: string): DependencyRecord {
  return {
    targetType: 'S3',
    targetId: `arn:aws:s3:::${bucket}`,
    direction: 'INBOUND_TRIGGER',
    confidence: 'HIGH',
    discoveryMethods: ['RESOURCE_POLICY'],
    relationshipType: 'BUCKET_NOTIFICATION',
  };
}

function sqsTrigger(queueName: string, maximumRetryAttempts: number): DependencyRecord {
  return {
    targetType: 'SQS',
    targetId: `arn:aws:sqs:${REGION}:${ACCOUNT_ID}:${queueName}`,
    direction: 'INBOUND_TRIGGER',
    confidence: 'HIGH',
    discoveryMethods: ['EVENT_SOURCE_MAPPING'],
    relationshipType: 'EVENT_SOURCE_MAPPING',
    metadata: { maximumRetryAttempts },
  };
}

function eventBridgeTrigger(ruleName: string, maximumRetryAttempts?: number): DependencyRecord {
  return {
    targetType: 'EVENTBRIDGE',
    targetId: `arn:aws:events:${REGION}:${ACCOUNT_ID}:rule/${ruleName}`,
    direction: 'INBOUND_TRIGGER',
    confidence: 'HIGH',
    discoveryMethods: ['RESOURCE_POLICY'],
    relationshipType: 'RULE_TARGET',
    metadata: maximumRetryAttempts !== undefined ? { retryPolicy: { MaximumRetryAttempts: maximumRetryAttempts } } : undefined,
  };
}

function outbound(targetType: DependencyTargetType, targetId: string, confidence: DependencyRecord['confidence'] = 'HIGH'): DependencyRecord {
  return {
    targetType,
    targetId,
    direction: 'OUTBOUND_CALL',
    confidence,
    discoveryMethods: confidence === 'HIGH' ? ['ENV_VAR_PATTERN', 'IAM_PERMISSION'] : ['IAM_PERMISSION'],
  };
}

function dynamoTable(name: string): string {
  return `arn:aws:dynamodb:${REGION}:${ACCOUNT_ID}:table/${name}`;
}

// ---------------------------------------------------------------------------
// 1. API Gateway -> Lambda -> DynamoDB (write path). Synchronous end to end;
//    DLQ/async-retry controls aren't applicable (see
//    `appliesToAsyncFailureHandling`) since the only inbound trigger is a
//    pure API Gateway integration. Low error rate, healthy dependency.
//    Expected tier: LOW (~18) — the single-point-of-failure and
//    synchronous-dependency-ratio factors are non-zero (one synchronous
//    DynamoDB call with no fallback *is* a real, if modest, risk) but
//    nothing else contributes.
// ---------------------------------------------------------------------------
const ordersApiCreate: DemoFunctionFixture = (() => {
  const functionName = 'orders-api-create';
  const arn = lambdaArn(functionName);
  const table = dynamoTable('orders');
  return {
    config: config({ functionName, timeoutSeconds: 10, memorySizeMb: 512, reservedConcurrency: 20, handler: 'index.createOrder' }),
    dependencies: [apiGatewayTrigger('a1b2c3d4e5', 'prod', 'POST', '/orders'), outbound('DYNAMODB', table)],
    metrics: metrics(arn, functionName, { invocations: 82_400, errorRatePercent: 0.4, throttleRatePercent: 0, durationAvgMs: 95, durationP95Ms: 180 }),
    dependencyHealth: [healthyDynamoDb(table)],
    resilience: {
      functionArn: arn,
      implementedControls: [control('RESERVED_CONCURRENCY', 'Reserved concurrency', arn, { reservedConcurrency: 20 })],
      missingControls: [],
    },
  };
})();

// ---------------------------------------------------------------------------
// 2. API Gateway -> Lambda -> DynamoDB (read path). Same shape as #1, kept
//    separate to show a second realistic LOW example with a different
//    profile (read-only, faster, no reserved concurrency set).
//    Expected tier: LOW (~18).
// ---------------------------------------------------------------------------
const ordersApiGet: DemoFunctionFixture = (() => {
  const functionName = 'orders-api-get';
  const arn = lambdaArn(functionName);
  const table = dynamoTable('orders');
  return {
    config: config({ functionName, timeoutSeconds: 5, memorySizeMb: 256, handler: 'index.getOrder' }),
    dependencies: [apiGatewayTrigger('a1b2c3d4e5', 'prod', 'GET', '/orders/{id}'), outbound('DYNAMODB', table)],
    metrics: metrics(arn, functionName, { invocations: 210_000, errorRatePercent: 0.1, throttleRatePercent: 0, durationAvgMs: 40, durationP95Ms: 75 }),
    dependencyHealth: [healthyDynamoDb(table)],
    resilience: {
      functionArn: arn,
      implementedControls: [],
      missingControls: [control('RESERVED_CONCURRENCY', 'Reserved concurrency', arn)],
    },
  };
})();

// ---------------------------------------------------------------------------
// 3. S3 -> Lambda -> DynamoDB. S3 invokes asynchronously, so DLQ *is*
//    applicable here — and missing. Combined with a moderate error rate,
//    this is a deliberate LOW/MEDIUM boundary example (~30).
//    Expected tier: MEDIUM.
// ---------------------------------------------------------------------------
const imageThumbnailGenerator: DemoFunctionFixture = (() => {
  const functionName = 'image-thumbnail-generator';
  const arn = lambdaArn(functionName);
  const table = dynamoTable('image-processing-status');
  return {
    config: config({ functionName, timeoutSeconds: 15, memorySizeMb: 1024, handler: 'index.generateThumbnail' }),
    dependencies: [s3Trigger('demo-shop-uploads'), outbound('DYNAMODB', table)],
    metrics: metrics(arn, functionName, { invocations: 14_200, errorRatePercent: 5, throttleRatePercent: 0, durationAvgMs: 900, durationP95Ms: 3_000 }),
    dependencyHealth: [healthyDynamoDb(table)],
    resilience: {
      functionArn: arn,
      implementedControls: [],
      missingControls: [
        control('LAMBDA_DLQ', 'Dead-letter queue', arn),
        control('LAMBDA_DESTINATION_ON_FAILURE', 'Asynchronous invocation on-failure destination', arn),
      ],
    },
  };
})();

// ---------------------------------------------------------------------------
// 4. SQS -> Lambda -> external processing. Calls a third-party payment/
//    shipping API over HTTPS — genuinely undiscoverable as an AWS
//    dependency, so it has zero outbound dependencies (an honest gap, not a
//    bug: static discovery can't see calls to non-AWS endpoints). No
//    outbound deps caps several factors at zero, but a saturated error rate,
//    a saturated throttle rate, no DLQ, no event-source-mapping retry
//    config, a maxed-out timeout, and a near-timeout p95 duration are enough
//    on their own. Expected tier: HIGH (~57).
// ---------------------------------------------------------------------------
const orderEventsProcessor: DemoFunctionFixture = (() => {
  const functionName = 'order-events-processor';
  const arn = lambdaArn(functionName);
  const queue = `arn:aws:sqs:${REGION}:${ACCOUNT_ID}:order-events-queue`;
  return {
    config: config({ functionName, timeoutSeconds: 900, memorySizeMb: 512, handler: 'index.processOrderEvent' }),
    dependencies: [sqsTrigger('order-events-queue', 0)],
    metrics: metrics(arn, functionName, { invocations: 9_800, errorRatePercent: 30, throttleRatePercent: 25, durationAvgMs: 400_000, durationP95Ms: 880_000 }),
    dependencyHealth: [unhealthySqs(queue, 450, 340)],
    resilience: {
      functionArn: arn,
      implementedControls: [],
      missingControls: [
        control('LAMBDA_DLQ', 'Dead-letter queue', arn),
        control('LAMBDA_DESTINATION_ON_FAILURE', 'Asynchronous invocation on-failure destination', arn),
        control('EVENT_SOURCE_MAPPING_RETRY_CONFIG', 'Event source mapping retry configuration', queue, { maximumRetryAttempts: 0 }),
      ],
    },
  };
})();

// ---------------------------------------------------------------------------
// 5. EventBridge -> Lambda -> S3. A scheduled report export with a
//    moderate error rate and no DLQ.
//    Expected tier: MEDIUM (~32).
// ---------------------------------------------------------------------------
const scheduledReportExport: DemoFunctionFixture = (() => {
  const functionName = 'scheduled-report-export';
  const arn = lambdaArn(functionName);
  const bucket = 'arn:aws:s3:::demo-shop-reports';
  return {
    config: config({ functionName, timeoutSeconds: 60, memorySizeMb: 512, handler: 'index.exportDailyReport' }),
    dependencies: [eventBridgeTrigger('daily-report-export-schedule'), outbound('S3', bucket)],
    metrics: metrics(arn, functionName, { invocations: 30, errorRatePercent: 8, throttleRatePercent: 0, durationAvgMs: 2_500, durationP95Ms: 5_000 }),
    dependencyHealth: [],
    resilience: {
      functionArn: arn,
      implementedControls: [],
      missingControls: [
        control('LAMBDA_DLQ', 'Dead-letter queue', arn),
        control('LAMBDA_DESTINATION_ON_FAILURE', 'Asynchronous invocation on-failure destination', arn),
      ],
    },
  };
})();

// ---------------------------------------------------------------------------
// 6. Lambda -> Lambda -> DynamoDB (part 1 of 2 — the caller). SQS-triggered
//    dispatcher that synchronously invokes `inventory-updater` (#7) — a
//    same-account direct SDK invoke, discoverable only via the dispatcher's
//    own IAM permissions (LOW confidence). A function-to-function call is
//    always flagged as a single-point-of-failure regardless of anything
//    else. Combined with a high error rate, a maxed-out timeout, and a
//    near-timeout p95 duration (but a *healthy* downstream and a
//    well-configured event source mapping), this lands HIGH (~57) rather
//    than CRITICAL — the missing DLQ and the SPOF pattern are real, but
//    resilience elsewhere is solid.
//    Expected tier: HIGH.
// ---------------------------------------------------------------------------
const orderFulfillmentDispatcher: DemoFunctionFixture = (() => {
  const functionName = 'order-fulfillment-dispatcher';
  const arn = lambdaArn(functionName);
  const queue = `arn:aws:sqs:${REGION}:${ACCOUNT_ID}:fulfillment-dispatch-queue`;
  const inventoryUpdaterArn = lambdaArn('inventory-updater');
  return {
    config: config({ functionName, timeoutSeconds: 900, memorySizeMb: 512, handler: 'index.dispatchFulfillment' }),
    dependencies: [sqsTrigger('fulfillment-dispatch-queue', 3), outbound('LAMBDA', inventoryUpdaterArn, 'LOW')],
    metrics: metrics(arn, functionName, { invocations: 41_000, errorRatePercent: 18, throttleRatePercent: 5, durationAvgMs: 300_000, durationP95Ms: 850_000 }),
    dependencyHealth: [healthySqs(queue), healthyLambdaDependency(inventoryUpdaterArn)],
    resilience: {
      functionArn: arn,
      implementedControls: [control('EVENT_SOURCE_MAPPING_RETRY_CONFIG', 'Event source mapping retry configuration', queue, { maximumRetryAttempts: 3 })],
      missingControls: [
        control('LAMBDA_DLQ', 'Dead-letter queue', arn),
        control('LAMBDA_DESTINATION_ON_FAILURE', 'Asynchronous invocation on-failure destination', arn),
      ],
    },
  };
})();

// ---------------------------------------------------------------------------
// 7. Lambda -> Lambda -> DynamoDB (part 2 of 2 — the callee). Invoked
//    directly by #6's SDK call, which leaves no discoverable inbound
//    trigger at all (a real, honest limitation: a direct same-account
//    `lambda:Invoke` needs no resource-based policy, so static discovery
//    can't see it from the callee's side) — `dependencies` is empty. Good
//    resilience (a DLQ is configured anyway, out of caution) and a healthy
//    DynamoDB dependency keep this LOW despite the synchronous coupling.
//    Expected tier: LOW (~19).
// ---------------------------------------------------------------------------
const inventoryUpdater: DemoFunctionFixture = (() => {
  const functionName = 'inventory-updater';
  const arn = lambdaArn(functionName);
  const table = dynamoTable('inventory');
  return {
    config: config({
      functionName,
      timeoutSeconds: 10,
      memorySizeMb: 256,
      handler: 'index.updateInventory',
      deadLetterConfig: { targetArn: `arn:aws:sqs:${REGION}:${ACCOUNT_ID}:inventory-updater-dlq` },
    }),
    dependencies: [outbound('DYNAMODB', table)],
    metrics: metrics(arn, functionName, { invocations: 41_000, errorRatePercent: 1, throttleRatePercent: 0, durationAvgMs: 60, durationP95Ms: 150 }),
    dependencyHealth: [healthyDynamoDb(table)],
    resilience: {
      functionArn: arn,
      implementedControls: [control('LAMBDA_DLQ', 'Dead-letter queue', arn, { targetArn: `arn:aws:sqs:${REGION}:${ACCOUNT_ID}:inventory-updater-dlq` })],
      missingControls: [],
    },
  };
})();

// ---------------------------------------------------------------------------
// 8. API Gateway -> Lambda -> DynamoDB + SNS. A payment webhook: synchronous
//    entry point (DLQ not applicable), two outbound dependencies (one
//    synchronous DynamoDB write, one fire-and-forget SNS notification), a
//    saturated error rate, a saturated throttle rate, an unhealthy DynamoDB
//    table, a maxed-out timeout, and a near-timeout p95 duration.
//    Expected tier: HIGH (~51) — a second, independently-arrived-at HIGH
//    example with a very different shape from #4/#6 (synchronous, not
//    async; two outbound deps, not zero or one).
// ---------------------------------------------------------------------------
const paymentWebhookHandler: DemoFunctionFixture = (() => {
  const functionName = 'payment-webhook-handler';
  const arn = lambdaArn(functionName);
  const table = dynamoTable('payments');
  const topic = `arn:aws:sns:${REGION}:${ACCOUNT_ID}:payment-notifications`;
  return {
    config: config({ functionName, timeoutSeconds: 900, memorySizeMb: 256, reservedConcurrency: 5, handler: 'index.handlePaymentWebhook' }),
    dependencies: [apiGatewayTrigger('p9q8r7s6t5', 'prod', 'POST', '/webhooks/payment'), outbound('DYNAMODB', table), outbound('SNS', topic)],
    metrics: metrics(arn, functionName, { invocations: 63_500, errorRatePercent: 22, throttleRatePercent: 20, durationAvgMs: 400_000, durationP95Ms: 850_000 }),
    dependencyHealth: [unhealthyDynamoDb(table, 40)],
    resilience: {
      functionArn: arn,
      implementedControls: [control('RESERVED_CONCURRENCY', 'Reserved concurrency', arn, { reservedConcurrency: 5 })],
      missingControls: [],
    },
  };
})();

// ---------------------------------------------------------------------------
// 9. EventBridge -> Lambda -> S3 + DynamoDB. A nightly audit-log archiver
//    with good resilience (a DLQ is configured) and a low error rate —
//    a second, independent LOW example, this time with two outbound
//    dependencies instead of one.
//    Expected tier: LOW (~17).
// ---------------------------------------------------------------------------
const auditLogArchiver: DemoFunctionFixture = (() => {
  const functionName = 'audit-log-archiver';
  const arn = lambdaArn(functionName);
  const table = dynamoTable('audit-log-entries');
  const bucket = 'arn:aws:s3:::demo-shop-audit-archive';
  return {
    config: config({
      functionName,
      timeoutSeconds: 120,
      memorySizeMb: 512,
      handler: 'index.archiveAuditLogs',
      deadLetterConfig: { targetArn: `arn:aws:sqs:${REGION}:${ACCOUNT_ID}:audit-log-archiver-dlq` },
    }),
    dependencies: [eventBridgeTrigger('nightly-audit-archive-schedule'), outbound('DYNAMODB', table), outbound('S3', bucket)],
    metrics: metrics(arn, functionName, { invocations: 1, errorRatePercent: 1, throttleRatePercent: 0, durationAvgMs: 4_000, durationP95Ms: 8_000 }),
    dependencyHealth: [healthyDynamoDb(table)],
    resilience: {
      functionArn: arn,
      implementedControls: [control('LAMBDA_DLQ', 'Dead-letter queue', arn, { targetArn: `arn:aws:sqs:${REGION}:${ACCOUNT_ID}:audit-log-archiver-dlq` })],
      missingControls: [],
    },
  };
})();

// ---------------------------------------------------------------------------
// 10. Legacy, multi-dependency worst case: SQS -> Lambda -> DynamoDB +
//     another Lambda + SNS + an SSM parameter lookup. Everything that can
//     go wrong does: a saturated error rate, elevated throttling, no DLQ, no
//     event-source-mapping retry configuration, two unhealthy dependencies
//     plus a backlogged inbound queue, a maxed-out timeout, and a
//     near-timeout p95 duration — on top of the function-to-function
//     single-point-of-failure pattern and four outbound dependencies
//     driving up the structural factors too.
//     Expected tier: CRITICAL (~80).
// ---------------------------------------------------------------------------
const legacyOrderSync: DemoFunctionFixture = (() => {
  const functionName = 'legacy-order-sync';
  const arn = lambdaArn(functionName);
  const queue = `arn:aws:sqs:${REGION}:${ACCOUNT_ID}:legacy-order-sync-queue`;
  const table = dynamoTable('legacy-orders');
  const notifyRelayArn = `arn:aws:lambda:${REGION}:${ACCOUNT_ID}:function:legacy-notification-relay`;
  const topic = `arn:aws:sns:${REGION}:${ACCOUNT_ID}:legacy-order-alerts`;
  const parameter = `arn:aws:ssm:${REGION}:${ACCOUNT_ID}:parameter/legacy-order-sync/config`;
  return {
    config: config({ functionName, runtime: 'nodejs18.x', timeoutSeconds: 900, memorySizeMb: 256, handler: 'index.handler' }),
    dependencies: [
      sqsTrigger('legacy-order-sync-queue', 0),
      outbound('DYNAMODB', table),
      outbound('LAMBDA', notifyRelayArn, 'LOW'),
      outbound('SNS', topic),
      outbound('SSM_PARAMETER', parameter),
    ],
    metrics: metrics(arn, functionName, { invocations: 6_200, errorRatePercent: 25, throttleRatePercent: 15, durationAvgMs: 450_000, durationP95Ms: 870_000 }),
    dependencyHealth: [unhealthySqs(queue, 900, 4_500), unhealthyDynamoDb(table, 60), unhealthyLambdaDependency(notifyRelayArn, 12)],
    resilience: {
      functionArn: arn,
      implementedControls: [],
      missingControls: [
        control('LAMBDA_DLQ', 'Dead-letter queue', arn),
        control('LAMBDA_DESTINATION_ON_FAILURE', 'Asynchronous invocation on-failure destination', arn),
        control('EVENT_SOURCE_MAPPING_RETRY_CONFIG', 'Event source mapping retry configuration', queue, { maximumRetryAttempts: 0 }),
      ],
    },
  };
})();

/** All ten fixtures, in a fixed, stable order — see docs/demo-mode.md. */
export const DEMO_FUNCTION_FIXTURES: DemoFunctionFixture[] = [
  ordersApiCreate,
  ordersApiGet,
  imageThumbnailGenerator,
  orderEventsProcessor,
  scheduledReportExport,
  orderFulfillmentDispatcher,
  inventoryUpdater,
  paymentWebhookHandler,
  auditLogArchiver,
  legacyOrderSync,
];

export const DEMO_ACCOUNT_ID = ACCOUNT_ID;
export const DEMO_REGION = REGION;
