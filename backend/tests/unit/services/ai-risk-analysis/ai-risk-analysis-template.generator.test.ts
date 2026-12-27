import { buildTemplateAnalysis } from '../../../../src/services/ai-risk-analysis/ai-risk-analysis-template.generator';
import { AiRiskAnalysisContext } from '../../../../src/services/ai-risk-analysis/ai-risk-analysis-context';
import { LambdaFunctionConfig } from '../../../../src/models/lambda-function.model';
import { DependencyRecord, DependencyTargetType } from '../../../../src/models/dependency.model';
import { DependencyHealthSnapshot } from '../../../../src/models/dependency-health.model';
import { ResilienceAssessment } from '../../../../src/models/resilience.model';
import { FunctionMetricsSummary } from '../../../../src/services/cloudwatch.service';
import { RiskFactor, RiskScoreResult } from '../../../../src/models/risk-result.model';
import { AiRecommendation } from '../../../../src/models/ai-risk-analysis.model';

const FUNCTION_ARN = 'arn:aws:lambda:us-east-1:123456789012:function:order-processor';

function functionConfig(overrides: Partial<LambdaFunctionConfig> = {}): LambdaFunctionConfig {
  return {
    functionName: 'order-processor',
    functionArn: FUNCTION_ARN,
    runtime: 'nodejs22.x',
    memorySizeMb: 256,
    timeoutSeconds: 30,
    lastModified: '2026-01-01T00:00:00.000+0000',
    architectures: ['arm64'],
    executionRoleArn: 'arn:aws:iam::123456789012:role/order-processor-role',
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
    functionArn: FUNCTION_ARN,
    functionName: 'order-processor',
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

function dep(
  targetType: DependencyTargetType,
  targetId: string,
  direction: DependencyRecord['direction'],
  overrides: Partial<DependencyRecord> = {},
): DependencyRecord {
  return {
    targetType,
    targetId,
    direction,
    confidence: 'HIGH',
    discoveryMethods: ['IAM_PERMISSION'],
    ...overrides,
  };
}

function resilience(overrides: Partial<ResilienceAssessment> = {}): ResilienceAssessment {
  return {
    functionArn: FUNCTION_ARN,
    implementedControls: [],
    missingControls: [],
    ...overrides,
  };
}

function factor(id: RiskFactor['factor'], overrides: Partial<RiskFactor> = {}): RiskFactor {
  return { factor: id, rawValue: 0, weightedContribution: 0, maxContribution: 10, explanation: `${id} explanation`, ...overrides };
}

function riskResult(factorBreakdown: RiskFactor[]): RiskScoreResult {
  return {
    functionArn: FUNCTION_ARN,
    overallRiskScore: factorBreakdown.reduce((s, f) => s + f.weightedContribution, 0),
    riskLevel: 'HIGH',
    scoringModelVersion: '1.0.0',
    factorBreakdown,
    resilienceMechanisms: resilience(),
  };
}

function ctx(overrides: Partial<AiRiskAnalysisContext> = {}): AiRiskAnalysisContext {
  return {
    functionConfig: functionConfig(),
    dependencies: [],
    metrics: metrics(),
    dependencyHealth: [],
    resilience: resilience(),
    risk: riskResult([]),
    ...overrides,
  };
}

function findByService(recs: AiRecommendation[], service: AiRecommendation['suggestedAWSService']) {
  return recs.find((r) => r.suggestedAWSService === service);
}

describe('buildTemplateAnalysis', () => {
  it('never invokes any model — every output field is derived purely from the given inputs', () => {
    const input = ctx({ risk: riskResult([factor('ERROR_RATE', { rawValue: 12, weightedContribution: 9 })]) });
    const result = buildTemplateAnalysis(input);
    expect(result.summary).toContain('order-processor');
    expect(result.summary).toContain('ERROR_RATE');
  });

  it('produces a well-configured summary and no recommendations when no factor contributes', () => {
    const input = ctx({ risk: riskResult([factor('ERROR_RATE', { weightedContribution: 0 })]) });
    const result = buildTemplateAnalysis(input);
    expect(result.summary).toMatch(/no individual risk factor/);
    expect(result.recommendations).toHaveLength(0);
  });

  it('every recommendation matches the required schema, with a non-empty reason grounded in the factor', () => {
    const input = ctx({
      dependencies: [dep('LAMBDA', 'arn:aws:lambda:us-east-1:123456789012:function:downstream-fn', 'OUTBOUND_CALL')],
      risk: riskResult([factor('SINGLE_POINT_OF_FAILURE', { rawValue: true, weightedContribution: 5, maxContribution: 5 })]),
    });
    const result = buildTemplateAnalysis(input);
    for (const rec of result.recommendations) {
      expect(rec.title).toBeTruthy();
      expect(rec.description).toBeTruthy();
      expect(['LOW', 'MEDIUM', 'HIGH', 'CRITICAL']).toContain(rec.severity);
      expect(rec.affectedDependency).toBeTruthy();
      expect(rec.suggestedAWSService).toBeTruthy();
      expect(rec.reason).toContain('SINGLE_POINT_OF_FAILURE');
    }
  });

  it('computes severity from the factor\'s own share of its max contribution, independent of overall risk tier', () => {
    const lowSeverityFactor = factor('THROTTLE_RATE', { weightedContribution: 1, maxContribution: 10 }); // 10% -> LOW
    const criticalSeverityFactor = factor('MISSING_DLQ', { weightedContribution: 8, maxContribution: 8 }); // 100% -> CRITICAL
    const input = ctx({ risk: riskResult([lowSeverityFactor, criticalSeverityFactor]) });

    const result = buildTemplateAnalysis(input);
    const throttleRec = result.recommendations.find((r) => r.reason.includes('THROTTLE_RATE'));
    const dlqRec = result.recommendations.find((r) => r.reason.includes('MISSING_DLQ'));
    expect(throttleRec?.severity).toBe('LOW');
    expect(dlqRec?.severity).toBe('CRITICAL');
  });

  it('grounds a MISSING_DLQ recommendation in the specific SQS trigger', () => {
    const sqsTrigger = dep('SQS', 'arn:aws:sqs:us-east-1:123456789012:orders-queue', 'INBOUND_TRIGGER', {
      discoveryMethods: ['EVENT_SOURCE_MAPPING'],
      relationshipType: 'EVENT_SOURCE_MAPPING',
    });
    const input = ctx({
      dependencies: [sqsTrigger],
      risk: riskResult([factor('MISSING_DLQ', { rawValue: false, weightedContribution: 8, maxContribution: 8 })]),
    });

    const result = buildTemplateAnalysis(input);
    const rec = findByService(result.recommendations, 'AWS_LAMBDA_DESTINATIONS');
    expect(rec).toBeDefined();
    expect(rec!.affectedDependency).toBe('arn:aws:sqs:us-east-1:123456789012:orders-queue');
    expect(rec!.description).toContain('orders-queue');
  });

  it('falls back to the function\'s own ARN as affectedDependency when there is no specific dependency to name', () => {
    const input = ctx({
      dependencies: [],
      risk: riskResult([factor('TIMEOUT_HYGIENE', { rawValue: 900, weightedContribution: 5, maxContribution: 5 })]),
    });
    const result = buildTemplateAnalysis(input);
    expect(result.recommendations[0].affectedDependency).toBe(FUNCTION_ARN);
  });

  it('grounds a SINGLE_POINT_OF_FAILURE recommendation in the specific downstream Lambda and offers SQS decoupling', () => {
    const downstream = dep('LAMBDA', 'arn:aws:lambda:us-east-1:123456789012:function:downstream-fn', 'OUTBOUND_CALL');
    const input = ctx({
      dependencies: [downstream],
      risk: riskResult([factor('SINGLE_POINT_OF_FAILURE', { rawValue: true, weightedContribution: 5, maxContribution: 5 })]),
    });

    const result = buildTemplateAnalysis(input);
    const services = result.recommendations.map((r) => r.suggestedAWSService);
    expect(services).toContain('AMAZON_SQS');
    for (const rec of result.recommendations) {
      expect(rec.affectedDependency).toBe('arn:aws:lambda:us-east-1:123456789012:function:downstream-fn');
    }
    expect(result.failureScenarios[0].description).toContain('downstream-fn');
  });

  it('offers both SQS and EventBridge decoupling for a high synchronous dependency ratio driven by a Lambda call', () => {
    const downstream = dep('LAMBDA', 'arn:aws:lambda:us-east-1:123456789012:function:downstream-fn', 'OUTBOUND_CALL');
    const input = ctx({
      dependencies: [downstream],
      risk: riskResult([
        factor('SYNCHRONOUS_DEPENDENCY_RATIO', { rawValue: 1, weightedContribution: 10, maxContribution: 10 }),
      ]),
    });

    const result = buildTemplateAnalysis(input);
    const services = result.recommendations.map((r) => r.suggestedAWSService);
    expect(services).toEqual(expect.arrayContaining(['AMAZON_SQS', 'AMAZON_EVENTBRIDGE']));
  });

  it('grounds a DIRECT_SERVICE_COUPLING recommendation in the actual coupled resource', () => {
    const table = dep('DYNAMODB', 'arn:aws:dynamodb:us-east-1:123456789012:table/orders', 'OUTBOUND_CALL');
    const input = ctx({
      dependencies: [table],
      risk: riskResult([factor('DIRECT_SERVICE_COUPLING', { rawValue: 1, weightedContribution: 2, maxContribution: 6 })]),
    });

    const result = buildTemplateAnalysis(input);
    const fallback = result.recommendations.find((r) => r.title.includes('fallback'));
    expect(fallback?.description).toContain('orders');
    expect(fallback?.affectedDependency).toBe('arn:aws:dynamodb:us-east-1:123456789012:table/orders');
  });

  it('grounds a DEPENDENCY_HEALTH recommendation in the specific unhealthy dependency', () => {
    const queue = dep('SQS', 'arn:aws:sqs:us-east-1:123456789012:orders-queue', 'OUTBOUND_CALL');
    const dependencyHealth: DependencyHealthSnapshot[] = [
      {
        targetType: 'SQS',
        targetId: 'arn:aws:sqs:us-east-1:123456789012:orders-queue',
        namespace: 'AWS/SQS',
        windowStart: '2026-01-01T00:00:00.000Z',
        windowEnd: '2026-01-02T00:00:00.000Z',
        metrics: [{ name: 'ApproximateNumberOfMessagesVisible', stat: 'Maximum', value: 5000, status: 'OK' }],
      },
    ];
    const input = ctx({
      dependencies: [queue],
      dependencyHealth,
      risk: riskResult([factor('DEPENDENCY_HEALTH', { rawValue: 1, weightedContribution: 3, maxContribution: 10 })]),
    });

    const result = buildTemplateAnalysis(input);
    expect(result.recommendations.every((r) => r.affectedDependency === 'arn:aws:sqs:us-east-1:123456789012:orders-queue')).toBe(
      true,
    );
  });

  it('recommends retry+jitter grounded in the specific event source mapping for MISSING_RETRY_CONFIG', () => {
    const queue = dep('SQS', 'arn:aws:sqs:us-east-1:123456789012:orders-queue', 'INBOUND_TRIGGER', {
      discoveryMethods: ['EVENT_SOURCE_MAPPING'],
      relationshipType: 'EVENT_SOURCE_MAPPING',
    });
    const input = ctx({
      dependencies: [queue],
      risk: riskResult([factor('MISSING_RETRY_CONFIG', { rawValue: true, weightedContribution: 6, maxContribution: 6 })]),
    });

    const result = buildTemplateAnalysis(input);
    const services = result.recommendations.map((r) => r.suggestedAWSService);
    expect(services).toEqual(expect.arrayContaining(['AWS_LAMBDA_EVENT_SOURCE_MAPPING', 'APPLICATION_CODE']));
    expect(result.recommendations.every((r) => r.affectedDependency === 'arn:aws:sqs:us-east-1:123456789012:orders-queue')).toBe(
      true,
    );
  });

  it('recommends idempotency (backed by DynamoDB) alongside retry-with-backoff for a high error rate', () => {
    const input = ctx({
      risk: riskResult([factor('ERROR_RATE', { rawValue: 20, weightedContribution: 15, maxContribution: 15 })]),
    });

    const result = buildTemplateAnalysis(input);
    const services = result.recommendations.map((r) => r.suggestedAWSService);
    expect(services).toEqual(expect.arrayContaining(['AWS_SDK_RETRY_CONFIGURATION', 'AMAZON_DYNAMODB']));
  });

  it('recommends reserved concurrency grounded in the observed throttle rate and current setting', () => {
    const input = ctx({
      functionConfig: functionConfig({ reservedConcurrency: 5 }),
      metrics: metrics({ throttleRatePercent: 18, concurrentExecutionsMax: 5 }),
      risk: riskResult([factor('THROTTLE_RATE', { rawValue: 18, weightedContribution: 9, maxContribution: 10 })]),
    });

    const result = buildTemplateAnalysis(input);
    const rec = findByService(result.recommendations, 'AWS_LAMBDA_RESERVED_CONCURRENCY');
    expect(rec?.description).toContain('5');
    expect(rec?.affectedDependency).toBe(FUNCTION_ARN);
  });
});
