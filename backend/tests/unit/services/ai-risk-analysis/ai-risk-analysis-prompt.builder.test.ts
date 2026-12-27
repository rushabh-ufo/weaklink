import { buildNarrativePrompt } from '../../../../src/services/ai-risk-analysis/ai-risk-analysis-prompt.builder';
import { AiRiskAnalysisContext } from '../../../../src/services/ai-risk-analysis/ai-risk-analysis-context';
import { LambdaFunctionConfig } from '../../../../src/models/lambda-function.model';
import { ResilienceAssessment } from '../../../../src/models/resilience.model';
import { FunctionMetricsSummary } from '../../../../src/services/cloudwatch.service';
import { RiskScoreResult } from '../../../../src/models/risk-result.model';

function functionConfig(overrides: Partial<LambdaFunctionConfig> = {}): LambdaFunctionConfig {
  return {
    functionName: 'order-processor',
    functionArn: 'arn:aws:lambda:us-east-1:123456789012:function:order-processor',
    runtime: 'nodejs22.x',
    memorySizeMb: 256,
    timeoutSeconds: 30,
    lastModified: '2026-01-01T00:00:00.000+0000',
    architectures: ['arm64'],
    executionRoleArn: 'arn:aws:iam::123456789012:role/order-processor-role',
    codeSizeBytes: 1024,
    packageType: 'Zip',
    environmentVariables: { DB_PASSWORD: 'super-secret-value', SOME_FLAG: 'true' },
    layerArns: [],
    fileSystemConfigs: [],
    tags: {},
    ...overrides,
  };
}

function metrics(): FunctionMetricsSummary {
  return {
    functionArn: 'arn:aws:lambda:us-east-1:123456789012:function:order-processor',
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
  };
}

function resilience(): ResilienceAssessment {
  return { functionArn: 'arn:aws:lambda:us-east-1:123456789012:function:order-processor', implementedControls: [], missingControls: [] };
}

function riskResult(): RiskScoreResult {
  return {
    functionArn: 'arn:aws:lambda:us-east-1:123456789012:function:order-processor',
    overallRiskScore: 62,
    riskLevel: 'HIGH',
    scoringModelVersion: '1.0.0',
    factorBreakdown: [
      { factor: 'ERROR_RATE', rawValue: 5, weightedContribution: 4, maxContribution: 15, explanation: 'Error rate is 5%.' },
    ],
    resilienceMechanisms: resilience(),
  };
}

describe('buildNarrativePrompt', () => {
  it('never includes environment variable values, secret or not', () => {
    const ctx: AiRiskAnalysisContext = {
      functionConfig: functionConfig(),
      dependencies: [],
      metrics: metrics(),
      dependencyHealth: [],
      resilience: resilience(),
      risk: riskResult(),
    };
    const { system, user } = buildNarrativePrompt(ctx);
    expect(system + user).not.toContain('super-secret-value');
    expect(system + user).not.toContain('DB_PASSWORD');
  });

  it('presents the score and tier as locked facts, not something to compute', () => {
    const ctx: AiRiskAnalysisContext = {
      functionConfig: functionConfig(),
      dependencies: [],
      metrics: metrics(),
      dependencyHealth: [],
      resilience: resilience(),
      risk: riskResult(),
    };
    const { system, user } = buildNarrativePrompt(ctx);
    expect(system).toMatch(/never change the numeric score/i);
    expect(user).toContain('overallRiskScore: 62/100');
    expect(user).toContain('riskLevel: HIGH');
  });

  it('lists only the allowed AWS services and severity levels', () => {
    const ctx: AiRiskAnalysisContext = {
      functionConfig: functionConfig(),
      dependencies: [],
      metrics: metrics(),
      dependencyHealth: [],
      resilience: resilience(),
      risk: riskResult(),
    };
    const { system } = buildNarrativePrompt(ctx);
    for (const service of [
      'AMAZON_SQS',
      'AMAZON_SNS',
      'AMAZON_EVENTBRIDGE',
      'AWS_LAMBDA_DESTINATIONS',
      'AWS_LAMBDA_DEAD_LETTER_QUEUE',
      'AWS_LAMBDA_EVENT_SOURCE_MAPPING',
      'AWS_LAMBDA_RESERVED_CONCURRENCY',
      'AWS_LAMBDA_PROVISIONED_CONCURRENCY',
      'AWS_LAMBDA_CONFIGURATION',
      'AWS_STEP_FUNCTIONS',
      'AMAZON_CLOUDWATCH',
      'AMAZON_DYNAMODB',
      'AWS_SDK_RETRY_CONFIGURATION',
      'APPLICATION_CODE',
    ]) {
      expect(system).toContain(service);
    }
    for (const level of ['LOW', 'MEDIUM', 'HIGH', 'CRITICAL']) {
      expect(system).toContain(level);
    }
  });

  it('requires the exact structured JSON schema, including per-recommendation fields', () => {
    const ctx: AiRiskAnalysisContext = {
      functionConfig: functionConfig(),
      dependencies: [],
      metrics: metrics(),
      dependencyHealth: [],
      resilience: resilience(),
      risk: riskResult(),
    };
    const { system } = buildNarrativePrompt(ctx);
    for (const field of [
      '"functionName"',
      '"summary"',
      '"failureScenarios"',
      '"recommendations"',
      '"title"',
      '"description"',
      '"severity"',
      '"affectedDependency"',
      '"suggestedAWSService"',
      '"reason"',
    ]) {
      expect(system).toContain(field);
    }
  });

  it('tells the model which affectedDependency values are valid: discovered dependencies and the function itself', () => {
    const ctx: AiRiskAnalysisContext = {
      functionConfig: functionConfig(),
      dependencies: [
        {
          targetType: 'SQS',
          targetId: 'arn:aws:sqs:us-east-1:123456789012:orders-queue',
          direction: 'INBOUND_TRIGGER',
          confidence: 'HIGH',
          discoveryMethods: ['EVENT_SOURCE_MAPPING'],
        },
      ],
      metrics: metrics(),
      dependencyHealth: [],
      resilience: resilience(),
      risk: riskResult(),
    };
    const { user } = buildNarrativePrompt(ctx);
    expect(user).toContain('arn:aws:lambda:us-east-1:123456789012:function:order-processor (the function itself)');
    expect(user).toContain('arn:aws:sqs:us-east-1:123456789012:orders-queue');
  });
});
