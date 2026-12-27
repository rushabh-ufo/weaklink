import { RiskEngineService } from '../../../src/services/risk-engine.service';
import { LambdaFunctionConfig } from '../../../src/models/lambda-function.model';
import { DependencyRecord, DependencyTargetType } from '../../../src/models/dependency.model';
import { DependencyHealthMetric, DependencyHealthSnapshot } from '../../../src/models/dependency-health.model';
import { ResilienceAssessment, ResilienceControl } from '../../../src/models/resilience.model';
import { FunctionMetricsSummary } from '../../../src/services/cloudwatch.service';
import { RiskFactor, RiskScoreResult } from '../../../src/models/risk-result.model';

function functionConfig(overrides: Partial<LambdaFunctionConfig> = {}): LambdaFunctionConfig {
  return {
    functionName: 'my-fn',
    functionArn: 'arn:aws:lambda:us-east-1:123456789012:function:my-fn',
    runtime: 'nodejs22.x',
    memorySizeMb: 256,
    timeoutSeconds: 30,
    lastModified: '2026-01-01T00:00:00.000+0000',
    architectures: ['arm64'],
    executionRoleArn: 'arn:aws:iam::123456789012:role/my-fn-role',
    codeSizeBytes: 1024,
    packageType: 'Zip',
    environmentVariables: {},
    layerArns: [],
    fileSystemConfigs: [],
    tags: {},
    ...overrides,
  };
}

function metrics(overrides: Partial<FunctionMetricsSummary> = {}): FunctionMetricsSummary {
  return {
    functionArn: 'arn:aws:lambda:us-east-1:123456789012:function:my-fn',
    functionName: 'my-fn',
    windowStart: '2026-01-01T00:00:00.000Z',
    windowEnd: '2026-01-02T00:00:00.000Z',
    status: 'OK',
    hasInvocations: true,
    invocations: 1000,
    errors: 0,
    throttles: 0,
    errorRatePercent: 0,
    throttleRatePercent: 0,
    durationAvgMs: 100,
    durationP95Ms: 150,
    concurrentExecutionsMax: 2,
    ...overrides,
  };
}

function outboundDep(
  targetType: DependencyTargetType,
  targetId: string,
  overrides: Partial<DependencyRecord> = {},
): DependencyRecord {
  return {
    targetType,
    targetId,
    direction: 'OUTBOUND_CALL',
    confidence: 'HIGH',
    discoveryMethods: ['IAM_PERMISSION'],
    ...overrides,
  };
}

function inboundTrigger(
  targetType: DependencyTargetType,
  targetId: string,
  relationshipType: DependencyRecord['relationshipType'],
  overrides: Partial<DependencyRecord> = {},
): DependencyRecord {
  return {
    targetType,
    targetId,
    direction: 'INBOUND_TRIGGER',
    confidence: 'HIGH',
    discoveryMethods: ['EVENT_SOURCE_MAPPING'],
    relationshipType,
    ...overrides,
  };
}

const FUNCTION_ARN = 'arn:aws:lambda:us-east-1:123456789012:function:my-fn';

interface ResilienceOverrides {
  /** undefined = failure-capture controls (DLQ/on-failure destination) are not applicable at all for this scenario. */
  dlqApplicable?: boolean;
  hasDlq?: boolean;
  hasFailureDestination?: boolean;
  hasReservedConcurrency?: boolean;
  /** undefined = no event source mapping retry data available (not applicable). */
  esmRetryConfigured?: boolean;
}

/** Builds a ResilienceAssessment from a simple boolean description, for tests that don't exercise ResilienceAnalyzerService itself. */
function resilience(overrides: ResilienceOverrides = {}): ResilienceAssessment {
  const implementedControls: ResilienceControl[] = [];
  const missingControls: ResilienceControl[] = [];
  const push = (implemented: boolean, control: Omit<ResilienceControl, 'evidence'>) =>
    (implemented ? implementedControls : missingControls).push(control);

  if (overrides.dlqApplicable ?? true) {
    push(overrides.hasDlq ?? false, { category: 'LAMBDA_DLQ', label: 'Dead-letter queue', scope: FUNCTION_ARN });
    push(overrides.hasFailureDestination ?? false, {
      category: 'LAMBDA_DESTINATION_ON_FAILURE',
      label: 'Asynchronous invocation on-failure destination',
      scope: FUNCTION_ARN,
    });
  }

  if (overrides.hasReservedConcurrency !== undefined) {
    push(overrides.hasReservedConcurrency, {
      category: 'RESERVED_CONCURRENCY',
      label: 'Reserved concurrency',
      scope: FUNCTION_ARN,
    });
  }

  if (overrides.esmRetryConfigured !== undefined) {
    push(overrides.esmRetryConfigured, {
      category: 'EVENT_SOURCE_MAPPING_RETRY_CONFIG',
      label: 'Event source mapping retry configuration',
      scope: 'arn:aws:sqs:us-east-1:123456789012:in-q',
    });
  }

  return { functionArn: FUNCTION_ARN, implementedControls, missingControls };
}

function healthMetric(name: string, value: number | null, status: 'OK' | 'UNAVAILABLE' = 'OK'): DependencyHealthMetric {
  return { name, stat: 'Sum', value, status };
}

function healthSnapshot(
  targetType: DependencyTargetType,
  targetId: string,
  metricsList: DependencyHealthMetric[],
): DependencyHealthSnapshot {
  return {
    targetType,
    targetId,
    namespace: 'AWS/Test',
    windowStart: '2026-01-01T00:00:00.000Z',
    windowEnd: '2026-01-02T00:00:00.000Z',
    metrics: metricsList,
  };
}

function getFactor(result: RiskScoreResult, id: RiskFactor['factor']): RiskFactor {
  const found = result.factorBreakdown.find((f) => f.factor === id);
  if (!found) {
    throw new Error(`Factor ${id} missing from breakdown`);
  }
  return found;
}

const service = new RiskEngineService();

/** A fully clean, minimal-risk baseline used as the starting point for every scenario below. */
function scoreScenario(overrides: {
  metrics?: FunctionMetricsSummary;
  dependencies?: DependencyRecord[];
  health?: DependencyHealthSnapshot[];
  resilience?: ResilienceAssessment;
  functionConfig?: LambdaFunctionConfig;
} = {}): RiskScoreResult {
  return service.score(
    overrides.functionConfig ?? functionConfig(),
    overrides.dependencies ?? [],
    overrides.metrics ?? metrics(),
    overrides.health ?? [],
    overrides.resilience ?? resilience({ hasDlq: true }),
  );
}

describe('RiskEngineService', () => {
  describe('output shape', () => {
    it('always includes all 12 factors, even when every one contributes 0', () => {
      const result = scoreScenario();

      expect(result.factorBreakdown).toHaveLength(12);
      expect(result.factorBreakdown.map((f) => f.factor).sort()).toEqual(
        [
          'ERROR_RATE',
          'THROTTLE_RATE',
          'DEPENDENCY_COUNT',
          'SYNCHRONOUS_DEPENDENCY_RATIO',
          'DEPENDENCY_HEALTH',
          'MISSING_DLQ',
          'MISSING_RETRY_CONFIG',
          'TIMEOUT_HYGIENE',
          'DURATION_TIMEOUT_RATIO',
          'DIRECT_SERVICE_COUPLING',
          'HIGH_FAN_OUT',
          'SINGLE_POINT_OF_FAILURE',
        ].sort(),
      );
    });

    it('every factor carries an explanation string and a maxContribution', () => {
      const result = scoreScenario();
      for (const factor of result.factorBreakdown) {
        expect(typeof factor.explanation).toBe('string');
        expect(factor.explanation.length).toBeGreaterThan(0);
        expect(typeof factor.maxContribution).toBe('number');
      }
    });

    it('echoes the resilience mechanisms it was given', () => {
      const res = resilience({ hasDlq: true, hasReservedConcurrency: true });
      const result = scoreScenario({ resilience: res });
      expect(result.resilienceMechanisms).toEqual(res);
    });

    it('is deterministic — identical inputs produce an identical result', () => {
      const deps = [outboundDep('DYNAMODB', 'arn:aws:dynamodb:us-east-1:123456789012:table/Orders')];
      const a = scoreScenario({ dependencies: deps });
      const b = scoreScenario({ dependencies: deps });
      expect(a).toEqual(b);
    });

    it('reports the scoring model version used', () => {
      const result = scoreScenario();
      expect(result.scoringModelVersion).toBe('1.0.0');
    });

    it('never produces a score outside [0, 100]', () => {
      const result = scoreScenario({
        metrics: metrics({ errorRatePercent: 100, throttleRatePercent: 100 }),
        dependencies: Array.from({ length: 20 }, (_, i) =>
          outboundDep('DYNAMODB', `arn:aws:dynamodb:us-east-1:123456789012:table/T${i}`),
        ),
      });
      expect(result.overallRiskScore).toBeGreaterThanOrEqual(0);
      expect(result.overallRiskScore).toBeLessThanOrEqual(100);
    });
  });

  describe('ERROR_RATE factor', () => {
    it('contributes 0 when there are no invocations', () => {
      const result = scoreScenario({ metrics: metrics({ hasInvocations: false, errorRatePercent: null }) });
      expect(getFactor(result, 'ERROR_RATE').weightedContribution).toBe(0);
    });

    it('contributes 0 and is marked unavailable when metrics status is UNAVAILABLE', () => {
      const result = scoreScenario({ metrics: metrics({ status: 'UNAVAILABLE', hasInvocations: false, errorRatePercent: null }) });
      const factor = getFactor(result, 'ERROR_RATE');
      expect(factor.weightedContribution).toBe(0);
      expect(factor.rawValue).toBe('unavailable');
    });

    it('scales linearly below the saturation point', () => {
      const result = scoreScenario({ metrics: metrics({ errorRatePercent: 10 }) });
      // saturationPercent=20, maxContribution=15 -> 10 * (15/20) = 7.5
      expect(getFactor(result, 'ERROR_RATE').weightedContribution).toBeCloseTo(7.5, 1);
    });

    it('saturates at the configured max for a high error rate', () => {
      const result = scoreScenario({ metrics: metrics({ errorRatePercent: 50 }) });
      expect(getFactor(result, 'ERROR_RATE').weightedContribution).toBe(15);
    });
  });

  describe('THROTTLE_RATE factor', () => {
    it('scales linearly and saturates at the configured max', () => {
      const low = scoreScenario({ metrics: metrics({ throttleRatePercent: 4 }) });
      const high = scoreScenario({ metrics: metrics({ throttleRatePercent: 50 }) });
      expect(getFactor(low, 'THROTTLE_RATE').weightedContribution).toBeCloseTo(2, 1); // 4 * (10/20) = 2
      expect(getFactor(high, 'THROTTLE_RATE').weightedContribution).toBe(10);
    });
  });

  describe('DEPENDENCY_COUNT factor', () => {
    it('adds one point per unique outbound dependency', () => {
      const deps = [
        outboundDep('SQS', 'arn:aws:sqs:us-east-1:123456789012:q1'),
        outboundDep('SNS', 'arn:aws:sns:us-east-1:123456789012:t1'),
      ];
      const result = scoreScenario({ dependencies: deps });
      expect(getFactor(result, 'DEPENDENCY_COUNT').weightedContribution).toBe(2);
    });

    it('de-duplicates by targetId', () => {
      const deps = [
        outboundDep('SQS', 'arn:aws:sqs:us-east-1:123456789012:q1', { discoveryMethods: ['IAM_PERMISSION'] }),
        outboundDep('SQS', 'arn:aws:sqs:us-east-1:123456789012:q1', { discoveryMethods: ['ENV_VAR_PATTERN'] }),
      ];
      const result = scoreScenario({ dependencies: deps });
      expect(getFactor(result, 'DEPENDENCY_COUNT').rawValue).toBe(1);
    });

    it('ignores inbound triggers — only counts outbound dependencies', () => {
      const deps = [inboundTrigger('SQS', 'arn:aws:sqs:us-east-1:123456789012:trigger-q', 'EVENT_SOURCE_MAPPING')];
      const result = scoreScenario({ dependencies: deps });
      expect(getFactor(result, 'DEPENDENCY_COUNT').weightedContribution).toBe(0);
    });

    it('saturates at 8', () => {
      const deps = Array.from({ length: 15 }, (_, i) =>
        outboundDep('DYNAMODB', `arn:aws:dynamodb:us-east-1:123456789012:table/T${i}`),
      );
      const result = scoreScenario({ dependencies: deps });
      expect(getFactor(result, 'DEPENDENCY_COUNT').weightedContribution).toBe(8);
    });
  });

  describe('SYNCHRONOUS_DEPENDENCY_RATIO factor', () => {
    it('contributes 0 with no outbound dependencies', () => {
      const result = scoreScenario();
      expect(getFactor(result, 'SYNCHRONOUS_DEPENDENCY_RATIO').weightedContribution).toBe(0);
    });

    it('contributes the full max when every dependency is synchronous', () => {
      const deps = [
        outboundDep('DYNAMODB', 'arn:aws:dynamodb:us-east-1:123456789012:table/Orders'),
        outboundDep('S3', 'arn:aws:s3:::my-bucket'),
      ];
      const result = scoreScenario({ dependencies: deps });
      expect(getFactor(result, 'SYNCHRONOUS_DEPENDENCY_RATIO').weightedContribution).toBe(10);
    });

    it('contributes 0 when every dependency is asynchronous', () => {
      const deps = [
        outboundDep('SQS', 'arn:aws:sqs:us-east-1:123456789012:q1'),
        outboundDep('SNS', 'arn:aws:sns:us-east-1:123456789012:t1'),
      ];
      const result = scoreScenario({ dependencies: deps });
      expect(getFactor(result, 'SYNCHRONOUS_DEPENDENCY_RATIO').weightedContribution).toBe(0);
    });

    it('scales proportionally for a mix', () => {
      const deps = [
        outboundDep('DYNAMODB', 'arn:aws:dynamodb:us-east-1:123456789012:table/Orders'), // sync
        outboundDep('SQS', 'arn:aws:sqs:us-east-1:123456789012:q1'), // async
      ];
      const result = scoreScenario({ dependencies: deps });
      expect(getFactor(result, 'SYNCHRONOUS_DEPENDENCY_RATIO').weightedContribution).toBe(5); // 50% * 10
    });
  });

  describe('DEPENDENCY_HEALTH factor', () => {
    it('contributes 0 when all dependency health metrics are healthy', () => {
      const health = [healthSnapshot('SQS', 'q1', [healthMetric('ApproximateNumberOfMessagesVisible', 5)])];
      const result = scoreScenario({ health });
      expect(getFactor(result, 'DEPENDENCY_HEALTH').weightedContribution).toBe(0);
    });

    it('adds 3 points per unhealthy dependency, saturating at the max', () => {
      const health = [
        healthSnapshot('SQS', 'q1', [healthMetric('ApproximateNumberOfMessagesVisible', 5000)]), // >= 1000 threshold
        healthSnapshot('DYNAMODB', 't1', [healthMetric('ThrottledRequests', 10)]), // >= 1 threshold
      ];
      const result = scoreScenario({ health });
      expect(getFactor(result, 'DEPENDENCY_HEALTH').weightedContribution).toBe(6);
    });

    it('does not count a metric whose status is UNAVAILABLE as unhealthy', () => {
      const health = [
        healthSnapshot('SQS', 'q1', [healthMetric('ApproximateNumberOfMessagesVisible', null, 'UNAVAILABLE')]),
      ];
      const result = scoreScenario({ health });
      expect(getFactor(result, 'DEPENDENCY_HEALTH').weightedContribution).toBe(0);
    });
  });

  describe('MISSING_DLQ factor', () => {
    // Applicability itself is ResilienceAnalyzerService's job (see resilience-analyzer.service.test.ts);
    // the risk engine only reads whether LAMBDA_DLQ/LAMBDA_DESTINATION_ON_FAILURE appear in either list at all.
    it('is not applicable when the resilience assessment has no failure-capture entries', () => {
      const result = scoreScenario({ resilience: resilience({ dlqApplicable: false }) });
      expect(getFactor(result, 'MISSING_DLQ').weightedContribution).toBe(0);
      expect(getFactor(result, 'MISSING_DLQ').rawValue).toBe('not applicable');
    });

    it('penalizes when neither a DLQ nor a failure destination is implemented', () => {
      const result = scoreScenario({ resilience: resilience() });
      expect(getFactor(result, 'MISSING_DLQ').weightedContribution).toBe(8);
    });

    it('does not penalize when a DLQ is implemented', () => {
      const result = scoreScenario({ resilience: resilience({ hasDlq: true }) });
      expect(getFactor(result, 'MISSING_DLQ').weightedContribution).toBe(0);
    });

    it('does not penalize when a failure destination is implemented instead of a DLQ', () => {
      const result = scoreScenario({ resilience: resilience({ hasFailureDestination: true }) });
      expect(getFactor(result, 'MISSING_DLQ').weightedContribution).toBe(0);
    });
  });

  describe('MISSING_RETRY_CONFIG factor', () => {
    it('is not applicable when the resilience assessment has no event source mapping retry entries', () => {
      const result = scoreScenario({ resilience: resilience() });
      expect(getFactor(result, 'MISSING_RETRY_CONFIG').rawValue).toBe('not applicable');
    });

    it('penalizes when an event source mapping retry control is reported missing', () => {
      const result = scoreScenario({ resilience: resilience({ esmRetryConfigured: false }) });
      expect(getFactor(result, 'MISSING_RETRY_CONFIG').weightedContribution).toBe(6);
    });

    it('does not penalize when the event source mapping retry control is implemented', () => {
      const result = scoreScenario({ resilience: resilience({ esmRetryConfigured: true }) });
      expect(getFactor(result, 'MISSING_RETRY_CONFIG').weightedContribution).toBe(0);
    });
  });

  describe('TIMEOUT_HYGIENE factor', () => {
    it('penalizes the platform maximum timeout', () => {
      const result = scoreScenario({ functionConfig: functionConfig({ timeoutSeconds: 900 }) });
      expect(getFactor(result, 'TIMEOUT_HYGIENE').weightedContribution).toBe(5);
    });

    it('penalizes the unmodified default timeout', () => {
      const result = scoreScenario({ functionConfig: functionConfig({ timeoutSeconds: 3 }) });
      expect(getFactor(result, 'TIMEOUT_HYGIENE').weightedContribution).toBe(3);
    });

    it('does not penalize a deliberately tuned timeout', () => {
      const result = scoreScenario({ functionConfig: functionConfig({ timeoutSeconds: 30 }) });
      expect(getFactor(result, 'TIMEOUT_HYGIENE').weightedContribution).toBe(0);
    });
  });

  describe('DURATION_TIMEOUT_RATIO factor', () => {
    it('contributes 0 comfortably under the timeout', () => {
      const result = scoreScenario({
        functionConfig: functionConfig({ timeoutSeconds: 10 }),
        metrics: metrics({ durationP95Ms: 2000 }), // 20% of 10s
      });
      expect(getFactor(result, 'DURATION_TIMEOUT_RATIO').weightedContribution).toBe(0);
    });

    it('ramps up between 50% and 100% of the timeout', () => {
      const result = scoreScenario({
        functionConfig: functionConfig({ timeoutSeconds: 10 }),
        metrics: metrics({ durationP95Ms: 7500 }), // 75% of 10s
      });
      expect(getFactor(result, 'DURATION_TIMEOUT_RATIO').weightedContribution).toBeCloseTo(5, 1);
    });

    it('saturates at the timeout itself', () => {
      const result = scoreScenario({
        functionConfig: functionConfig({ timeoutSeconds: 10 }),
        metrics: metrics({ durationP95Ms: 10000 }),
      });
      expect(getFactor(result, 'DURATION_TIMEOUT_RATIO').weightedContribution).toBe(10);
    });

    it('prefers p95 over average when both are present', () => {
      const result = scoreScenario({
        functionConfig: functionConfig({ timeoutSeconds: 10 }),
        metrics: metrics({ durationAvgMs: 1000, durationP95Ms: 10000 }),
      });
      expect(getFactor(result, 'DURATION_TIMEOUT_RATIO').weightedContribution).toBe(10);
    });

    it('contributes 0 when no duration data is available', () => {
      const result = scoreScenario({ metrics: metrics({ durationAvgMs: null, durationP95Ms: null }) });
      expect(getFactor(result, 'DURATION_TIMEOUT_RATIO').weightedContribution).toBe(0);
    });
  });

  describe('DIRECT_SERVICE_COUPLING factor', () => {
    it('adds 2 points per direct data-plane/secret-store dependency', () => {
      const deps = [
        outboundDep('DYNAMODB', 'arn:aws:dynamodb:us-east-1:123456789012:table/Orders'),
        outboundDep('S3', 'arn:aws:s3:::my-bucket'),
      ];
      const result = scoreScenario({ dependencies: deps });
      expect(getFactor(result, 'DIRECT_SERVICE_COUPLING').weightedContribution).toBe(4);
    });

    it('does not count SQS/SNS/EventBridge/Kinesis toward this factor', () => {
      const deps = [
        outboundDep('SQS', 'arn:aws:sqs:us-east-1:123456789012:q1'),
        outboundDep('KINESIS', 'arn:aws:kinesis:us-east-1:123456789012:stream/s1'),
      ];
      const result = scoreScenario({ dependencies: deps });
      expect(getFactor(result, 'DIRECT_SERVICE_COUPLING').weightedContribution).toBe(0);
    });

    it('saturates at 6', () => {
      const deps = [
        outboundDep('DYNAMODB', 'arn:aws:dynamodb:us-east-1:123456789012:table/T1'),
        outboundDep('S3', 'arn:aws:s3:::b1'),
        outboundDep('SECRETS_MANAGER', 'arn:aws:secretsmanager:us-east-1:123456789012:secret:s1'),
        outboundDep('SSM_PARAMETER', 'arn:aws:ssm:us-east-1:123456789012:parameter/p1'),
      ];
      const result = scoreScenario({ dependencies: deps });
      expect(getFactor(result, 'DIRECT_SERVICE_COUPLING').weightedContribution).toBe(6);
    });
  });

  describe('HIGH_FAN_OUT factor', () => {
    it('contributes 0 within the normal range', () => {
      const deps = Array.from({ length: 3 }, (_, i) =>
        outboundDep('DYNAMODB', `arn:aws:dynamodb:us-east-1:123456789012:table/T${i}`),
      );
      const result = scoreScenario({ dependencies: deps });
      expect(getFactor(result, 'HIGH_FAN_OUT').weightedContribution).toBe(0);
    });

    it('applies the middle tier at 6 dependencies', () => {
      const deps = Array.from({ length: 6 }, (_, i) =>
        outboundDep('DYNAMODB', `arn:aws:dynamodb:us-east-1:123456789012:table/T${i}`),
      );
      const result = scoreScenario({ dependencies: deps });
      expect(getFactor(result, 'HIGH_FAN_OUT').weightedContribution).toBe(4);
    });

    it('applies the top tier at 9+ dependencies', () => {
      const deps = Array.from({ length: 9 }, (_, i) =>
        outboundDep('DYNAMODB', `arn:aws:dynamodb:us-east-1:123456789012:table/T${i}`),
      );
      const result = scoreScenario({ dependencies: deps });
      expect(getFactor(result, 'HIGH_FAN_OUT').weightedContribution).toBe(7);
    });
  });

  describe('SINGLE_POINT_OF_FAILURE factor', () => {
    it('flags a synchronous Lambda-to-Lambda dependency', () => {
      const deps = [outboundDep('LAMBDA', 'arn:aws:lambda:us-east-1:123456789012:function:other-fn')];
      const result = scoreScenario({ dependencies: deps });
      expect(getFactor(result, 'SINGLE_POINT_OF_FAILURE').weightedContribution).toBe(5);
    });

    it('flags exactly one synchronous dependency with no redundancy', () => {
      const deps = [outboundDep('DYNAMODB', 'arn:aws:dynamodb:us-east-1:123456789012:table/Orders')];
      const result = scoreScenario({ dependencies: deps });
      expect(getFactor(result, 'SINGLE_POINT_OF_FAILURE').weightedContribution).toBe(5);
    });

    it('does not flag one asynchronous dependency', () => {
      const deps = [outboundDep('SQS', 'arn:aws:sqs:us-east-1:123456789012:q1')];
      const result = scoreScenario({ dependencies: deps });
      expect(getFactor(result, 'SINGLE_POINT_OF_FAILURE').weightedContribution).toBe(0);
    });

    it('does not flag multiple synchronous dependencies (there is some redundancy of paths)', () => {
      const deps = [
        outboundDep('DYNAMODB', 'arn:aws:dynamodb:us-east-1:123456789012:table/Orders'),
        outboundDep('S3', 'arn:aws:s3:::my-bucket'),
      ];
      const result = scoreScenario({ dependencies: deps });
      expect(getFactor(result, 'SINGLE_POINT_OF_FAILURE').weightedContribution).toBe(0);
    });
  });

  describe('end-to-end risk level scenarios', () => {
    it('LOW: a healthy, well-decoupled function with sensible configuration', () => {
      const result = service.score(
        functionConfig({ timeoutSeconds: 15 }),
        [
          outboundDep('SQS', 'arn:aws:sqs:us-east-1:123456789012:out-q'),
          outboundDep('SNS', 'arn:aws:sns:us-east-1:123456789012:topic'),
          inboundTrigger('SQS', 'arn:aws:sqs:us-east-1:123456789012:in-q', 'EVENT_SOURCE_MAPPING', {
            metadata: { maximumRetryAttempts: 3 },
          }),
        ],
        metrics({ errorRatePercent: 0.1, throttleRatePercent: 0, durationAvgMs: 200, durationP95Ms: 400 }),
        [],
        resilience({ hasDlq: true, hasReservedConcurrency: true }),
      );

      expect(result.riskLevel).toBe('LOW');
      expect(result.overallRiskScore).toBeLessThanOrEqual(29);
    });

    it('MEDIUM: a function with a handful of moderate issues', () => {
      const result = service.score(
        functionConfig({ timeoutSeconds: 15 }),
        [
          outboundDep('DYNAMODB', 'arn:aws:dynamodb:us-east-1:123456789012:table/Orders'),
          outboundDep('S3', 'arn:aws:s3:::uploads'),
          outboundDep('SECRETS_MANAGER', 'arn:aws:secretsmanager:us-east-1:123456789012:secret:creds'),
          outboundDep('SQS', 'arn:aws:sqs:us-east-1:123456789012:out-q'),
          outboundDep('SNS', 'arn:aws:sns:us-east-1:123456789012:topic'),
          outboundDep('KINESIS', 'arn:aws:kinesis:us-east-1:123456789012:stream/events'),
        ],
        metrics({ errorRatePercent: 8, throttleRatePercent: 0, durationP95Ms: 9000 }), // 60% of 15s timeout
        [
          healthSnapshot('DYNAMODB', 'arn:aws:dynamodb:us-east-1:123456789012:table/Orders', [
            healthMetric('ThrottledRequests', 2),
          ]),
        ],
        resilience(), // no DLQ, no inbound triggers discovered -> MISSING_DLQ applies by default
      );

      expect(result.riskLevel).toBe('MEDIUM');
      expect(result.overallRiskScore).toBeGreaterThanOrEqual(30);
      expect(result.overallRiskScore).toBeLessThanOrEqual(49);
    });

    it('HIGH: a function with several compounding structural and operational issues', () => {
      const result = service.score(
        functionConfig({ timeoutSeconds: 10 }),
        [
          outboundDep('DYNAMODB', 'arn:aws:dynamodb:us-east-1:123456789012:table/Orders'),
          outboundDep('S3', 'arn:aws:s3:::uploads'),
          outboundDep('SECRETS_MANAGER', 'arn:aws:secretsmanager:us-east-1:123456789012:secret:creds'),
          outboundDep('SQS', 'arn:aws:sqs:us-east-1:123456789012:out-q'),
          outboundDep('SNS', 'arn:aws:sns:us-east-1:123456789012:topic'),
          outboundDep('KINESIS', 'arn:aws:kinesis:us-east-1:123456789012:stream/events'),
          inboundTrigger('SQS', 'arn:aws:sqs:us-east-1:123456789012:in-q', 'EVENT_SOURCE_MAPPING', {
            metadata: { maximumRetryAttempts: 0 },
          }),
        ],
        metrics({ errorRatePercent: 10, throttleRatePercent: 6, durationP95Ms: 8500 }), // 85% of 10s timeout
        [
          healthSnapshot('DYNAMODB', 'arn:aws:dynamodb:us-east-1:123456789012:table/Orders', [
            healthMetric('ThrottledRequests', 5),
          ]),
        ],
        resilience(),
      );

      expect(result.riskLevel).toBe('HIGH');
      expect(result.overallRiskScore).toBeGreaterThanOrEqual(50);
      expect(result.overallRiskScore).toBeLessThanOrEqual(74);
    });

    it('CRITICAL: a function with nearly every risk factor triggered at once', () => {
      const result = service.score(
        functionConfig({ timeoutSeconds: 900 }), // platform max
        [
          outboundDep('DYNAMODB', 'arn:aws:dynamodb:us-east-1:123456789012:table/Orders'),
          outboundDep('S3', 'arn:aws:s3:::uploads'),
          outboundDep('SECRETS_MANAGER', 'arn:aws:secretsmanager:us-east-1:123456789012:secret:creds'),
          outboundDep('SSM_PARAMETER', 'arn:aws:ssm:us-east-1:123456789012:parameter/config'),
          outboundDep('API_GATEWAY', 'arn:aws:execute-api:us-east-1:123456789012:abc123/prod/GET/orders'),
          outboundDep('LAMBDA', 'arn:aws:lambda:us-east-1:123456789012:function:downstream-fn'),
          outboundDep('STEP_FUNCTIONS', 'arn:aws:states:us-east-1:123456789012:stateMachine:workflow'),
          outboundDep('KINESIS', 'arn:aws:kinesis:us-east-1:123456789012:stream/events'),
          outboundDep('SQS', 'arn:aws:sqs:us-east-1:123456789012:out-q'),
          inboundTrigger('SQS', 'arn:aws:sqs:us-east-1:123456789012:in-q', 'EVENT_SOURCE_MAPPING', {
            metadata: { maximumRetryAttempts: 0 },
          }),
        ],
        metrics({ errorRatePercent: 35, throttleRatePercent: 25, durationP95Ms: 900_000 }), // at the 900s timeout
        [
          healthSnapshot('DYNAMODB', 'arn:aws:dynamodb:us-east-1:123456789012:table/Orders', [
            healthMetric('ThrottledRequests', 20),
          ]),
          healthSnapshot('LAMBDA', 'arn:aws:lambda:us-east-1:123456789012:function:downstream-fn', [
            healthMetric('Errors', 15),
          ]),
        ],
        resilience(), // nothing configured
      );

      expect(result.riskLevel).toBe('CRITICAL');
      expect(result.overallRiskScore).toBeGreaterThanOrEqual(75);
    });
  });
});
