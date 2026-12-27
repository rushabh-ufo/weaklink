import { AnalysisOrchestratorService, AnalysisOrchestratorDependencies } from '../../../src/services/analysis-orchestrator.service';
import { LambdaDiscoveryService } from '../../../src/services/lambda-discovery.service';
import { DependencyDiscoveryService } from '../../../src/services/dependency-discovery.service';
import { CloudWatchService, FunctionMetricsSummary } from '../../../src/services/cloudwatch.service';
import { DependencyHealthService } from '../../../src/services/dependency-health.service';
import { ResilienceAnalyzerService } from '../../../src/services/resilience-analyzer.service';
import { RiskEngineService } from '../../../src/services/risk-engine.service';
import { AiRiskAnalysisService } from '../../../src/services/ai-risk-analysis.service';
import { AnalysisRepository } from '../../../src/repositories/analysis.repository';
import { AnalysisJob, FunctionAnalysisResult } from '../../../src/models/analysis.model';
import { LambdaFunctionConfig } from '../../../src/models/lambda-function.model';
import { DependencyRecord } from '../../../src/models/dependency.model';
import { ResilienceAssessment } from '../../../src/models/resilience.model';
import { RiskFactor, RiskScoreResult } from '../../../src/models/risk-result.model';
import { DependencyGraph } from '../../../src/models/dependency-graph.model';

function functionConfig(overrides: Partial<LambdaFunctionConfig> = {}): LambdaFunctionConfig {
  return {
    functionName: overrides.functionName ?? 'my-fn',
    functionArn: overrides.functionArn ?? 'arn:aws:lambda:us-east-1:123456789012:function:my-fn',
    runtime: 'nodejs22.x',
    memorySizeMb: 256,
    timeoutSeconds: 10,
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
    invocations: 100,
    errors: 0,
    throttles: 0,
    errorRatePercent: 0,
    throttleRatePercent: 0,
    durationAvgMs: 50,
    durationP95Ms: 80,
    concurrentExecutionsMax: 1,
    ...overrides,
  };
}

function resilience(overrides: Partial<ResilienceAssessment> = {}): ResilienceAssessment {
  return {
    functionArn: 'arn:aws:lambda:us-east-1:123456789012:function:my-fn',
    implementedControls: [],
    missingControls: [],
    ...overrides,
  };
}

function factor(id: RiskFactor['factor'], overrides: Partial<RiskFactor> = {}): RiskFactor {
  return { factor: id, rawValue: 0, weightedContribution: 0, maxContribution: 10, explanation: `${id} explanation`, ...overrides };
}

function riskResult(functionArn: string, overrides: Partial<RiskScoreResult> = {}): RiskScoreResult {
  return {
    functionArn,
    overallRiskScore: 20,
    riskLevel: 'LOW',
    scoringModelVersion: '1.0.0',
    factorBreakdown: [factor('ERROR_RATE')],
    resilienceMechanisms: resilience({ functionArn }),
    ...overrides,
  };
}

function job(overrides: Partial<AnalysisJob> = {}): AnalysisJob {
  return {
    analysisId: 'analysis-1',
    accountId: '123456789012',
    regions: ['us-east-1'],
    status: 'PENDING',
    totalFunctions: 0,
    completedCount: 0,
    failedCount: 0,
    createdAt: '2026-01-01T00:00:00.000Z',
    updatedAt: '2026-01-01T00:00:00.000Z',
    ...overrides,
  };
}

function outboundDep(targetId: string, overrides: Partial<DependencyRecord> = {}): DependencyRecord {
  return {
    targetType: 'SQS',
    targetId,
    direction: 'OUTBOUND_CALL',
    confidence: 'HIGH',
    discoveryMethods: ['IAM_PERMISSION'],
    ...overrides,
  };
}

function inboundDep(targetId: string, overrides: Partial<DependencyRecord> = {}): DependencyRecord {
  return {
    targetType: 'SQS',
    targetId,
    direction: 'INBOUND_TRIGGER',
    confidence: 'HIGH',
    discoveryMethods: ['EVENT_SOURCE_MAPPING'],
    ...overrides,
  };
}

// --- lightweight mocks for each collaborator, exposing only what the orchestrator calls ---

function mockLambdaDiscovery(
  impl: (...args: unknown[]) => Promise<LambdaFunctionConfig[]>,
): LambdaDiscoveryService {
  return { discoverFunctions: jest.fn(impl) } as unknown as LambdaDiscoveryService;
}

function mockDependencyDiscovery(
  byArn: Record<string, DependencyRecord[]> = {},
  impl?: (fn: LambdaFunctionConfig) => Promise<DependencyRecord[]>,
): DependencyDiscoveryService {
  return {
    resolveDependencies: jest.fn(impl ?? ((fn: LambdaFunctionConfig) => Promise.resolve(byArn[fn.functionArn] ?? []))),
  } as unknown as DependencyDiscoveryService;
}

function mockCloudWatch(impl?: (identity: { functionArn: string }) => Promise<FunctionMetricsSummary>): CloudWatchService {
  return {
    getFunctionMetrics: jest.fn(impl ?? ((identity: { functionArn: string }) => Promise.resolve(metrics({ functionArn: identity.functionArn })))),
  } as unknown as CloudWatchService;
}

function mockDependencyHealth(): DependencyHealthService {
  return { getHealthSnapshots: jest.fn().mockResolvedValue(new Map()) } as unknown as DependencyHealthService;
}

function mockResilienceAnalyzer(impl?: (fn: LambdaFunctionConfig) => Promise<ResilienceAssessment>): ResilienceAnalyzerService {
  return {
    analyze: jest.fn(impl ?? ((fn: LambdaFunctionConfig) => Promise.resolve(resilience({ functionArn: fn.functionArn })))),
  } as unknown as ResilienceAnalyzerService;
}

function mockRiskEngine(impl?: (fn: LambdaFunctionConfig) => RiskScoreResult): RiskEngineService {
  return {
    score: jest.fn(impl ?? ((fn: LambdaFunctionConfig) => riskResult(fn.functionArn))),
  } as unknown as RiskEngineService;
}

function mockRepository(): AnalysisRepository & {
  putAnalysisJob: jest.Mock;
  putFunctionAnalysisResult: jest.Mock;
  putDependencyGraph: jest.Mock;
} {
  return {
    putAnalysisJob: jest.fn().mockResolvedValue(undefined),
    putFunctionAnalysisResult: jest.fn().mockResolvedValue(undefined),
    putDependencyGraph: jest.fn().mockResolvedValue(undefined),
  } as unknown as AnalysisRepository & { putAnalysisJob: jest.Mock; putFunctionAnalysisResult: jest.Mock; putDependencyGraph: jest.Mock };
}

interface Harness {
  orchestrator: AnalysisOrchestratorService;
  deps: {
    lambdaDiscovery: LambdaDiscoveryService;
    dependencyDiscovery: DependencyDiscoveryService;
    cloudWatch: CloudWatchService;
    dependencyHealth: DependencyHealthService;
    resilienceAnalyzer: ResilienceAnalyzerService;
    riskEngine: RiskEngineService;
    repository: ReturnType<typeof mockRepository>;
  };
}

function harness(overrides: Partial<AnalysisOrchestratorDependencies> = {}, concurrency = 5): Harness {
  const deps = {
    lambdaDiscovery: overrides.lambdaDiscovery ?? mockLambdaDiscovery(() => Promise.resolve([functionConfig()])),
    dependencyDiscovery: overrides.dependencyDiscovery ?? mockDependencyDiscovery(),
    cloudWatch: overrides.cloudWatch ?? mockCloudWatch(),
    dependencyHealth: overrides.dependencyHealth ?? mockDependencyHealth(),
    resilienceAnalyzer: overrides.resilienceAnalyzer ?? mockResilienceAnalyzer(),
    riskEngine: overrides.riskEngine ?? mockRiskEngine(),
    repository: (overrides.repository as ReturnType<typeof mockRepository>) ?? mockRepository(),
    ...overrides,
  };
  const orchestrator = new AnalysisOrchestratorService(deps, concurrency);
  return { orchestrator, deps: deps as Harness['deps'] };
}

describe('AnalysisOrchestratorService', () => {
  describe('the happy path', () => {
    it('runs every stage for a single function and marks the job COMPLETED', async () => {
      const fn = functionConfig();
      const { orchestrator, deps } = harness({
        lambdaDiscovery: mockLambdaDiscovery(() => Promise.resolve([fn])),
        dependencyDiscovery: mockDependencyDiscovery({
          [fn.functionArn]: [
            outboundDep('arn:aws:sqs:us-east-1:123456789012:q'),
            inboundDep('arn:aws:sqs:us-east-1:123456789012:trigger-q'),
          ],
        }),
      });

      const result = await orchestrator.runAnalysis(job());

      expect(result.status).toBe('COMPLETED');
      expect(result.totalFunctions).toBe(1);
      expect(result.completedCount).toBe(1);
      expect(result.failedCount).toBe(0);

      // job persisted at least twice: RUNNING, then final COMPLETED
      const jobWrites = deps.repository.putAnalysisJob.mock.calls.map((c) => c[0].status);
      expect(jobWrites).toEqual(expect.arrayContaining(['RUNNING', 'COMPLETED']));

      expect(deps.repository.putFunctionAnalysisResult).toHaveBeenCalledTimes(1);
      const [analysisId, storedResult]: [string, FunctionAnalysisResult] = deps.repository.putFunctionAnalysisResult.mock.calls[0];
      expect(analysisId).toBe('analysis-1');
      expect(storedResult.analysisStatus).toBe('COMPLETE');
      expect(storedResult.risk).toBeDefined();
      expect(storedResult.aiAnalysis).toBeDefined();

      expect(deps.repository.putDependencyGraph).toHaveBeenCalledTimes(1);
      const [, graph]: [string, DependencyGraph] = deps.repository.putDependencyGraph.mock.calls[0];
      expect(graph.nodes).toEqual(
        expect.arrayContaining([
          expect.objectContaining({ id: fn.functionArn, type: 'LAMBDA', riskTier: 'LOW' }),
          expect.objectContaining({ id: 'arn:aws:sqs:us-east-1:123456789012:q', type: 'AWS_SERVICE' }),
        ]),
      );
      expect(graph.edges).toEqual(
        expect.arrayContaining([
          { source: fn.functionArn, target: 'arn:aws:sqs:us-east-1:123456789012:q', direction: 'OUTBOUND_CALL' },
          { source: 'arn:aws:sqs:us-east-1:123456789012:trigger-q', target: fn.functionArn, direction: 'INBOUND_TRIGGER' },
        ]),
      );
    });

    it('processes every discovered function', async () => {
      const fnA = functionConfig({ functionName: 'fn-a', functionArn: 'arn:aws:lambda:us-east-1:123456789012:function:fn-a' });
      const fnB = functionConfig({ functionName: 'fn-b', functionArn: 'arn:aws:lambda:us-east-1:123456789012:function:fn-b' });
      const { orchestrator, deps } = harness({
        lambdaDiscovery: mockLambdaDiscovery(() => Promise.resolve([fnA, fnB])),
      });

      const result = await orchestrator.runAnalysis(job());

      expect(result.totalFunctions).toBe(2);
      expect(result.completedCount).toBe(2);
      expect(deps.repository.putFunctionAnalysisResult).toHaveBeenCalledTimes(2);
    });
  });

  describe('function discovery failure', () => {
    it('aborts the whole analysis and marks the job FAILED without touching per-function stages', async () => {
      const dependencyDiscovery = mockDependencyDiscovery();
      const { orchestrator } = harness({
        lambdaDiscovery: mockLambdaDiscovery(() => Promise.reject(new Error('AssumeRole denied'))),
        dependencyDiscovery,
      });

      const result = await orchestrator.runAnalysis(job());

      expect(result.status).toBe('FAILED');
      expect(result.totalFunctions).toBe(0);
      expect(result.completedCount).toBe(0);
      expect(result.failedCount).toBe(0);
      expect(dependencyDiscovery.resolveDependencies).not.toHaveBeenCalled();
    });
  });

  describe('no functions in scope', () => {
    it('marks the job COMPLETED with zero functions rather than failing', async () => {
      const { orchestrator } = harness({ lambdaDiscovery: mockLambdaDiscovery(() => Promise.resolve([])) });

      const result = await orchestrator.runAnalysis(job());

      expect(result.status).toBe('COMPLETED');
      expect(result.totalFunctions).toBe(0);
    });
  });

  describe('per-function failure isolation', () => {
    it('one function throwing during metrics retrieval does not stop the others, and is recorded FAILED', async () => {
      const fnA = functionConfig({ functionName: 'fn-a', functionArn: 'arn:aws:lambda:us-east-1:123456789012:function:fn-a' });
      const fnB = functionConfig({ functionName: 'fn-b', functionArn: 'arn:aws:lambda:us-east-1:123456789012:function:fn-b' });
      const cloudWatch = mockCloudWatch((identity) =>
        identity.functionArn === fnA.functionArn
          ? Promise.reject(new Error('CloudWatch throttled'))
          : Promise.resolve(metrics({ functionArn: identity.functionArn })),
      );
      const { orchestrator, deps } = harness({
        lambdaDiscovery: mockLambdaDiscovery(() => Promise.resolve([fnA, fnB])),
        cloudWatch,
      });

      const result = await orchestrator.runAnalysis(job());

      expect(result.status).toBe('PARTIAL');
      expect(result.completedCount).toBe(1);
      expect(result.failedCount).toBe(1);

      const stored: FunctionAnalysisResult[] = deps.repository.putFunctionAnalysisResult.mock.calls.map((c) => c[1]);
      const failed = stored.find((r) => r.functionArn === fnA.functionArn)!;
      const succeeded = stored.find((r) => r.functionArn === fnB.functionArn)!;
      expect(failed.analysisStatus).toBe('FAILED');
      expect(failed.errorReason).toContain('CloudWatch throttled');
      expect(failed.risk).toBeUndefined();
      expect(succeeded.analysisStatus).toBe('COMPLETE');
    });

    it('marks the job FAILED (not PARTIAL) when every function fails', async () => {
      const { orchestrator } = harness({
        lambdaDiscovery: mockLambdaDiscovery(() => Promise.resolve([functionConfig()])),
        resilienceAnalyzer: mockResilienceAnalyzer(() => Promise.reject(new Error('permissions error'))),
      });

      const result = await orchestrator.runAnalysis(job());

      expect(result.status).toBe('FAILED');
      expect(result.completedCount).toBe(0);
      expect(result.failedCount).toBe(1);
    });

    it('a dependency-discovery failure degrades to zero known dependencies instead of failing the function', async () => {
      const fn = functionConfig();
      const dependencyDiscovery = {
        resolveDependencies: jest.fn().mockRejectedValue(new Error('unexpected')),
      } as unknown as DependencyDiscoveryService;
      const { orchestrator, deps } = harness({
        lambdaDiscovery: mockLambdaDiscovery(() => Promise.resolve([fn])),
        dependencyDiscovery,
      });

      const result = await orchestrator.runAnalysis(job());

      expect(result.status).toBe('COMPLETED');
      const [, stored]: [string, FunctionAnalysisResult] = deps.repository.putFunctionAnalysisResult.mock.calls[0];
      expect(stored.dependencies).toEqual([]);
      expect(stored.analysisStatus).toBe('COMPLETE');
    });

    it('a storage failure for one function counts it as failed without affecting the others', async () => {
      const fnA = functionConfig({ functionName: 'fn-a', functionArn: 'arn:aws:lambda:us-east-1:123456789012:function:fn-a' });
      const fnB = functionConfig({ functionName: 'fn-b', functionArn: 'arn:aws:lambda:us-east-1:123456789012:function:fn-b' });
      const { orchestrator, deps } = harness({ lambdaDiscovery: mockLambdaDiscovery(() => Promise.resolve([fnA, fnB])) });
      deps.repository.putFunctionAnalysisResult.mockImplementation((_analysisId: string, result: FunctionAnalysisResult) =>
        result.functionArn === fnA.functionArn ? Promise.reject(new Error('DynamoDB throttled')) : Promise.resolve(undefined),
      );

      const result = await orchestrator.runAnalysis(job());

      expect(result.status).toBe('PARTIAL');
      expect(result.completedCount).toBe(1);
      expect(result.failedCount).toBe(1);
    });
  });

  describe('AI recommendation generation', () => {
    it('records PARTIAL (keeping the valid risk score) when AI analysis throws, and still counts as succeeded', async () => {
      const fn = functionConfig();
      const brokenAi = { analyze: jest.fn().mockRejectedValue(new Error('bug')) } as unknown as AiRiskAnalysisService;
      const { orchestrator, deps } = harness({
        lambdaDiscovery: mockLambdaDiscovery(() => Promise.resolve([fn])),
        aiRiskAnalysis: brokenAi,
      });

      const result = await orchestrator.runAnalysis(job());

      expect(result.status).toBe('COMPLETED');
      expect(result.completedCount).toBe(1);
      const [, stored]: [string, FunctionAnalysisResult] = deps.repository.putFunctionAnalysisResult.mock.calls[0];
      expect(stored.analysisStatus).toBe('PARTIAL');
      expect(stored.risk).toBeDefined();
      expect(stored.aiAnalysis).toBeUndefined();
      // the graph should still get this function's risk tier even though AI failed:
      const [, graph]: [string, DependencyGraph] = deps.repository.putDependencyGraph.mock.calls[0];
      expect(graph.nodes.find((n) => n.id === fn.functionArn)?.riskTier).toBe('LOW');
    });

    it('uses the injected aiRiskAnalysis override regardless of the job\'s enableNarrative flag', async () => {
      const fn = functionConfig();
      const forcedAi = {
        analyze: jest.fn().mockResolvedValue({
          functionArn: fn.functionArn,
          functionName: fn.functionName,
          scoringModelVersion: '1.0.0',
          overallRiskScore: 20,
          riskLevel: 'LOW',
          summary: 'forced summary',
          failureScenarios: [],
          recommendations: [],
          narrativeSource: 'bedrock',
          generatedAt: '2026-01-01T00:00:00.000Z',
        }),
      } as unknown as AiRiskAnalysisService;
      const { orchestrator, deps } = harness({
        lambdaDiscovery: mockLambdaDiscovery(() => Promise.resolve([fn])),
        aiRiskAnalysis: forcedAi,
      });

      await orchestrator.runAnalysis(job({ options: undefined }));

      const [, stored]: [string, FunctionAnalysisResult] = deps.repository.putFunctionAnalysisResult.mock.calls[0];
      expect(stored.aiAnalysis?.summary).toBe('forced summary');
    });
  });

  describe('multi-region', () => {
    it('iterates every configured region — discover functions, discover dependencies, collect metrics — and aggregates results across all of them', async () => {
      const fnEast = functionConfig({ functionName: 'fn-east', functionArn: 'arn:aws:lambda:us-east-1:123456789012:function:fn-east' });
      const fnWest = functionConfig({ functionName: 'fn-west', functionArn: 'arn:aws:lambda:us-west-2:123456789012:function:fn-west' });
      let call = 0;
      const lambdaDiscovery = mockLambdaDiscovery(() => {
        call++;
        return Promise.resolve(call === 1 ? [fnEast] : [fnWest]);
      });
      const { orchestrator, deps } = harness({ lambdaDiscovery });

      const result = await orchestrator.runAnalysis(job({ regions: ['us-east-1', 'us-west-2'] }));

      expect(lambdaDiscovery.discoverFunctions).toHaveBeenCalledTimes(2);
      expect(result.status).toBe('COMPLETED');
      expect(result.totalFunctions).toBe(2);
      expect(result.completedCount).toBe(2);

      const [, graph]: [string, DependencyGraph] = deps.repository.putDependencyGraph.mock.calls[0];
      expect(graph.nodes.find((n) => n.id === fnEast.functionArn)).toMatchObject({ accountId: '123456789012', region: 'us-east-1' });
      expect(graph.nodes.find((n) => n.id === fnWest.functionArn)).toMatchObject({ accountId: '123456789012', region: 'us-west-2' });
    });

    it('one region\'s discovery failure does not abort the others, and degrades the job to PARTIAL', async () => {
      const fnWest = functionConfig({ functionName: 'fn-west', functionArn: 'arn:aws:lambda:us-west-2:123456789012:function:fn-west' });
      let call = 0;
      const lambdaDiscovery = mockLambdaDiscovery(() => {
        call++;
        return call === 1 ? Promise.reject(new Error('AssumeRole denied in us-east-1')) : Promise.resolve([fnWest]);
      });
      const { orchestrator } = harness({ lambdaDiscovery });

      const result = await orchestrator.runAnalysis(job({ regions: ['us-east-1', 'us-west-2'] }));

      expect(lambdaDiscovery.discoverFunctions).toHaveBeenCalledTimes(2);
      expect(result.status).toBe('PARTIAL');
      expect(result.totalFunctions).toBe(1);
      expect(result.completedCount).toBe(1);
    });

    it('marks the job FAILED when every configured region\'s discovery fails', async () => {
      const lambdaDiscovery = mockLambdaDiscovery(() => Promise.reject(new Error('denied')));
      const { orchestrator } = harness({ lambdaDiscovery });

      const result = await orchestrator.runAnalysis(job({ regions: ['us-east-1', 'us-west-2'] }));

      expect(result.status).toBe('FAILED');
      expect(result.totalFunctions).toBe(0);
      expect(result.completedCount).toBe(0);
    });

    it('parses a dependency target\'s own region/account from its ARN, independent of the discovering function\'s region', async () => {
      const fn = functionConfig({ functionArn: 'arn:aws:lambda:us-east-1:123456789012:function:my-fn' });
      const { orchestrator, deps } = harness({
        lambdaDiscovery: mockLambdaDiscovery(() => Promise.resolve([fn])),
        dependencyDiscovery: mockDependencyDiscovery({
          [fn.functionArn]: [outboundDep('arn:aws:sqs:us-west-2:999999999999:cross-region-q')],
        }),
      });

      await orchestrator.runAnalysis(job({ regions: ['us-east-1'] }));

      const [, graph]: [string, DependencyGraph] = deps.repository.putDependencyGraph.mock.calls[0];
      const depNode = graph.nodes.find((n) => n.id === 'arn:aws:sqs:us-west-2:999999999999:cross-region-q');
      expect(depNode).toMatchObject({ accountId: '999999999999', region: 'us-west-2' });
    });

    it('falls back to the discovering function\'s account/region for a dependency ARN with no region/account segment (e.g. S3)', async () => {
      const fn = functionConfig({ functionArn: 'arn:aws:lambda:us-east-1:123456789012:function:my-fn' });
      const { orchestrator, deps } = harness({
        lambdaDiscovery: mockLambdaDiscovery(() => Promise.resolve([fn])),
        dependencyDiscovery: mockDependencyDiscovery({
          [fn.functionArn]: [outboundDep('arn:aws:s3:::my-bucket', { targetType: 'S3' })],
        }),
      });

      await orchestrator.runAnalysis(job({ accountId: '123456789012', regions: ['us-east-1'] }));

      const [, graph]: [string, DependencyGraph] = deps.repository.putDependencyGraph.mock.calls[0];
      const depNode = graph.nodes.find((n) => n.id === 'arn:aws:s3:::my-bucket');
      expect(depNode).toMatchObject({ accountId: '123456789012', region: 'us-east-1' });
    });
  });

  describe('metrics', () => {
    function recordedMetrics(logSpy: jest.SpyInstance): Array<Record<string, unknown>> {
      return logSpy.mock.calls
        .map((c) => JSON.parse(c[0] as string))
        .filter((entry) => entry._aws !== undefined);
    }

    function metricValue(metrics: Array<Record<string, unknown>>, name: string): unknown {
      return metrics.find((m) => m.message === name)?.[name];
    }

    it('emits AnalysisStarted, FunctionsAnalyzed, DependenciesDiscovered, AnalysisCompleted, and AnalysisDuration on the happy path', async () => {
      const logSpy = jest.spyOn(console, 'log').mockImplementation(() => undefined);
      const fn = functionConfig();
      const { orchestrator } = harness({
        lambdaDiscovery: mockLambdaDiscovery(() => Promise.resolve([fn])),
        dependencyDiscovery: mockDependencyDiscovery({ [fn.functionArn]: [outboundDep('arn:aws:sqs:us-east-1:123456789012:q')] }),
      });

      await orchestrator.runAnalysis(job());

      const metrics = recordedMetrics(logSpy);
      const names = metrics.map((m) => m.message);
      expect(names).toEqual(
        expect.arrayContaining([
          'AnalysisStarted',
          'FunctionsAnalyzed',
          'DependenciesDiscovered',
          'AnalysisCompleted',
          'AnalysisDuration',
        ]),
      );
      expect(names).not.toContain('AnalysisFailed');
      expect(metricValue(metrics, 'DependenciesDiscovered')).toBe(1);
      expect(typeof metricValue(metrics, 'AnalysisDuration')).toBe('number');

      const started = metrics.find((m) => m.message === 'AnalysisStarted')!;
      expect(started).toMatchObject({ analysisId: 'analysis-1', accountId: '123456789012', regions: ['us-east-1'] });

      logSpy.mockRestore();
    });

    it('emits AnalysisFailed (not AnalysisCompleted) when the job fails outright', async () => {
      const logSpy = jest.spyOn(console, 'log').mockImplementation(() => undefined);
      const { orchestrator } = harness({
        lambdaDiscovery: mockLambdaDiscovery(() => Promise.reject(new Error('AssumeRole denied'))),
      });

      await orchestrator.runAnalysis(job());

      const metrics = recordedMetrics(logSpy);
      const names = metrics.map((m) => m.message);
      expect(names).toContain('AnalysisFailed');
      expect(names).not.toContain('AnalysisCompleted');
      expect(names).toContain('AWSAPIErrors');

      logSpy.mockRestore();
    });

    it('emits AWSAPIErrors for a region discovery failure, tagged with the failing region', async () => {
      const logSpy = jest.spyOn(console, 'log').mockImplementation(() => undefined);
      const { orchestrator } = harness({
        lambdaDiscovery: mockLambdaDiscovery(() => Promise.reject(new Error('denied'))),
      });

      await orchestrator.runAnalysis(job());

      const metrics = recordedMetrics(logSpy);
      const apiError = metrics.find((m) => m.message === 'AWSAPIErrors');
      expect(apiError).toMatchObject({ Region: 'us-east-1', Source: 'LambdaDiscovery' });

      logSpy.mockRestore();
    });

    it('emits AIAnalysisFailures (not counted as AWSAPIErrors) when AI recommendation generation throws', async () => {
      const logSpy = jest.spyOn(console, 'log').mockImplementation(() => undefined);
      const fn = functionConfig();
      const brokenAi = { analyze: jest.fn().mockRejectedValue(new Error('bug')) } as unknown as AiRiskAnalysisService;
      const { orchestrator } = harness({
        lambdaDiscovery: mockLambdaDiscovery(() => Promise.resolve([fn])),
        aiRiskAnalysis: brokenAi,
      });

      await orchestrator.runAnalysis(job());

      const metrics = recordedMetrics(logSpy);
      const names = metrics.map((m) => m.message);
      expect(names).toContain('AIAnalysisFailures');
      expect(names.filter((n) => n === 'AWSAPIErrors')).toHaveLength(0);
      expect(names).toContain('AnalysisCompleted');

      logSpy.mockRestore();
    });

    it('emits FunctionsAnalyzed once per function even when its pipeline fails before a risk score', async () => {
      const logSpy = jest.spyOn(console, 'log').mockImplementation(() => undefined);
      const { orchestrator } = harness({
        lambdaDiscovery: mockLambdaDiscovery(() => Promise.resolve([functionConfig()])),
        resilienceAnalyzer: mockResilienceAnalyzer(() => Promise.reject(new Error('permissions error'))),
      });

      await orchestrator.runAnalysis(job());

      const metrics = recordedMetrics(logSpy);
      const names = metrics.map((m) => m.message);
      expect(names.filter((n) => n === 'FunctionsAnalyzed')).toHaveLength(1);
      expect(names).toContain('AWSAPIErrors');

      logSpy.mockRestore();
    });
  });

  describe('logging', () => {
    it('logs progress for every named stage and logs errors for a failed function', async () => {
      const infoSpy = jest.spyOn(console, 'log').mockImplementation(() => undefined);
      const fnA = functionConfig({ functionName: 'fn-a', functionArn: 'arn:aws:lambda:us-east-1:123456789012:function:fn-a' });
      const { orchestrator } = harness({
        lambdaDiscovery: mockLambdaDiscovery(() => Promise.resolve([fnA])),
        riskEngine: mockRiskEngine(() => {
          throw new Error('scoring bug');
        }),
      });

      await orchestrator.runAnalysis(job());

      const messages = infoSpy.mock.calls.map((c) => JSON.parse(c[0] as string).message as string);
      expect(messages).toEqual(
        expect.arrayContaining([
          'Analysis started',
          'Discovered Lambda functions',
          'Discovered triggers',
          'Discovered downstream dependencies',
          'Retrieved Lambda metrics',
          'Retrieved dependency metrics',
          'Detected resilience mechanisms',
          'Function analysis failed before a risk score could be produced',
          'Stored analysis result',
          'Stored dependency graph',
          'Analysis finished',
        ]),
      );
      const levels = infoSpy.mock.calls.map((c) => JSON.parse(c[0] as string).level as string);
      expect(levels).toContain('ERROR');

      infoSpy.mockRestore();
    });
  });
});
