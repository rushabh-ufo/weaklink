import { AiRiskAnalysisService } from '../../../src/services/ai-risk-analysis.service';
import { NarrativeModelClient } from '../../../src/services/ai-risk-analysis/bedrock-narrative.client';
import { LambdaFunctionConfig } from '../../../src/models/lambda-function.model';
import { DependencyRecord } from '../../../src/models/dependency.model';
import { ResilienceAssessment } from '../../../src/models/resilience.model';
import { FunctionMetricsSummary } from '../../../src/services/cloudwatch.service';
import { RiskFactor, RiskScoreResult } from '../../../src/models/risk-result.model';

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
    errors: 50,
    throttles: 0,
    errorRatePercent: 5,
    throttleRatePercent: 0,
    durationAvgMs: 100,
    durationP95Ms: 150,
    concurrentExecutionsMax: 2,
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
    overallRiskScore: 62,
    riskLevel: 'HIGH',
    scoringModelVersion: '1.0.0',
    factorBreakdown,
    resilienceMechanisms: resilience(),
  };
}

const NO_DEPENDENCIES: DependencyRecord[] = [];

describe('AiRiskAnalysisService', () => {
  describe('without a model client (Bedrock disabled)', () => {
    it('returns a deterministic template-sourced analysis that echoes the locked score/tier/functionName unchanged', async () => {
      const service = new AiRiskAnalysisService();
      const risk = riskResult([factor('ERROR_RATE', { rawValue: 5, weightedContribution: 4 })]);
      const before = JSON.parse(JSON.stringify(risk));

      const result = await service.analyze(functionConfig(), NO_DEPENDENCIES, metrics(), [], resilience(), risk);

      expect(result.narrativeSource).toBe('template');
      expect(result.functionName).toBe('order-processor');
      expect(result.functionArn).toBe(FUNCTION_ARN);
      expect(result.overallRiskScore).toBe(62);
      expect(result.riskLevel).toBe('HIGH');
      expect(result.scoringModelVersion).toBe('1.0.0');
      expect(result.modelId).toBeUndefined();
      expect(risk).toEqual(before); // the "already-computed" risk result must never be mutated
    });
  });

  describe('with a model client', () => {
    function stubClient(response: string): NarrativeModelClient {
      return { generate: jest.fn().mockResolvedValue(response) };
    }

    function validBedrockResponse() {
      return JSON.stringify({
        functionName: 'order-processor',
        summary: 'Bedrock explanation of the risk.',
        failureScenarios: [{ title: 'Errors propagate', description: 'desc' }],
        recommendations: [
          {
            title: 'Retry',
            description: 'Add retries.',
            severity: 'HIGH',
            affectedDependency: FUNCTION_ARN,
            suggestedAWSService: 'AWS_SDK_RETRY_CONFIGURATION',
            reason: 'ERROR_RATE contributed 4/10 points.',
          },
        ],
      });
    }

    it('uses the model response, marks the source as bedrock, and echoes the modelId', async () => {
      const client = stubClient(validBedrockResponse());
      const service = new AiRiskAnalysisService(client, 'anthropic.claude-3-haiku-20240307-v1:0');
      const risk = riskResult([factor('ERROR_RATE', { rawValue: 5, weightedContribution: 4 })]);

      const result = await service.analyze(functionConfig(), NO_DEPENDENCIES, metrics(), [], resilience(), risk);

      expect(result.narrativeSource).toBe('bedrock');
      expect(result.modelId).toBe('anthropic.claude-3-haiku-20240307-v1:0');
      expect(result.summary).toBe('Bedrock explanation of the risk.');
      expect(result.recommendations[0].suggestedAWSService).toBe('AWS_SDK_RETRY_CONFIGURATION');
      expect(result.recommendations[0].severity).toBe('HIGH');
      // score/tier/functionName are still exactly what was already known, never taken from the model:
      expect(result.overallRiskScore).toBe(risk.overallRiskScore);
      expect(result.riskLevel).toBe(risk.riskLevel);
      expect(result.functionName).toBe('order-processor');
    });

    it('overwrites a mismatched functionName from the model with the known function name', async () => {
      const client = stubClient(JSON.stringify({ ...JSON.parse(validBedrockResponse()), functionName: 'wrong-name' }));
      const service = new AiRiskAnalysisService(client, 'model-id');
      const risk = riskResult([factor('ERROR_RATE', { rawValue: 5, weightedContribution: 4 })]);

      const result = await service.analyze(functionConfig(), NO_DEPENDENCIES, metrics(), [], resilience(), risk);

      expect(result.functionName).toBe('order-processor');
    });

    it('sorts recommendations by severity regardless of the order the model returned them in', async () => {
      const client = stubClient(
        JSON.stringify({
          functionName: 'order-processor',
          summary: 'summary',
          failureScenarios: [],
          recommendations: [
            {
              title: 'low',
              description: 'd',
              severity: 'LOW',
              affectedDependency: FUNCTION_ARN,
              suggestedAWSService: 'APPLICATION_CODE',
              reason: 'r',
            },
            {
              title: 'critical',
              description: 'd',
              severity: 'CRITICAL',
              affectedDependency: FUNCTION_ARN,
              suggestedAWSService: 'APPLICATION_CODE',
              reason: 'r',
            },
          ],
        }),
      );
      const service = new AiRiskAnalysisService(client, 'model-id');
      const risk = riskResult([factor('ERROR_RATE', { rawValue: 5, weightedContribution: 4 })]);

      const result = await service.analyze(functionConfig(), NO_DEPENDENCIES, metrics(), [], resilience(), risk);

      expect(result.recommendations.map((r) => r.title)).toEqual(['critical', 'low']);
    });

    it('falls back to the deterministic template when the model throws (e.g. throttled)', async () => {
      const client: NarrativeModelClient = { generate: jest.fn().mockRejectedValue(new Error('ThrottlingException')) };
      const service = new AiRiskAnalysisService(client, 'model-id');
      const risk = riskResult([factor('ERROR_RATE', { rawValue: 5, weightedContribution: 4 })]);

      const result = await service.analyze(functionConfig(), NO_DEPENDENCIES, metrics(), [], resilience(), risk);

      expect(result.narrativeSource).toBe('template');
      expect(result.modelId).toBeUndefined();
      expect(result.overallRiskScore).toBe(risk.overallRiskScore);
    });

    it('falls back to the deterministic template when the model response is malformed JSON', async () => {
      const client = stubClient('not valid json');
      const service = new AiRiskAnalysisService(client, 'model-id');
      const risk = riskResult([factor('ERROR_RATE', { rawValue: 5, weightedContribution: 4 })]);

      const result = await service.analyze(functionConfig(), NO_DEPENDENCIES, metrics(), [], resilience(), risk);

      expect(result.narrativeSource).toBe('template');
      expect(result.summary).toBeTruthy();
      expect(result.recommendations.length).toBeGreaterThan(0);
    });

    it('falls back to the deterministic template when every recommendation fails validation', async () => {
      const client = stubClient(
        JSON.stringify({
          functionName: 'order-processor',
          summary: 'summary',
          failureScenarios: [],
          recommendations: [
            {
              title: 't',
              description: 'd',
              severity: 'NOT_A_REAL_SEVERITY',
              affectedDependency: FUNCTION_ARN,
              suggestedAWSService: 'APPLICATION_CODE',
              reason: 'r',
            },
          ],
        }),
      );
      const service = new AiRiskAnalysisService(client, 'model-id');
      const risk = riskResult([factor('ERROR_RATE', { rawValue: 5, weightedContribution: 4 })]);

      const result = await service.analyze(functionConfig(), NO_DEPENDENCIES, metrics(), [], resilience(), risk);

      expect(result.narrativeSource).toBe('template');
    });

    it('never lets the model change the numeric score or tier even when it tries to', async () => {
      const client = stubClient(
        JSON.stringify({
          functionName: 'order-processor',
          summary: 'summary',
          overallRiskScore: 0,
          riskLevel: 'LOW',
          failureScenarios: [],
          recommendations: [
            {
              title: 't',
              description: 'd',
              severity: 'HIGH',
              affectedDependency: FUNCTION_ARN,
              suggestedAWSService: 'APPLICATION_CODE',
              reason: 'r',
            },
          ],
        }),
      );
      const service = new AiRiskAnalysisService(client, 'model-id');
      const risk = riskResult([factor('ERROR_RATE', { rawValue: 5, weightedContribution: 4 })]);

      const result = await service.analyze(functionConfig(), NO_DEPENDENCIES, metrics(), [], resilience(), risk);

      expect(result.overallRiskScore).toBe(62);
      expect(result.riskLevel).toBe('HIGH');
    });
  });
});
