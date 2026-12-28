import { AnalysisJob, AnalysisScope, AnalysisStatus, FunctionAnalysisResult } from '../models/analysis.model';
import { LambdaFunctionConfig } from '../models/lambda-function.model';
import { DependencyRecord } from '../models/dependency.model';
import { DependencyHealthSnapshot } from '../models/dependency-health.model';
import { ResilienceAssessment } from '../models/resilience.model';
import { RiskScoreResult, RiskTier } from '../models/risk-result.model';
import { AiRiskAnalysisResult } from '../models/ai-risk-analysis.model';
import { DependencyGraph, DependencyGraphEdge, DependencyGraphNode } from '../models/dependency-graph.model';
import { LambdaDiscoveryService, DiscoverFunctionsOptions } from './lambda-discovery.service';
import { DependencyDiscoveryService, ResolveDependenciesOptions } from './dependency-discovery.service';
import { CloudWatchService, FunctionIdentity, FunctionMetricsSummary } from './cloudwatch.service';
import { DependencyHealthService, DependencyIdentity } from './dependency-health.service';
import { ResilienceAnalyzerService } from './resilience-analyzer.service';
import { RiskEngineService } from './risk-engine.service';
import { AiRiskAnalysisService } from './ai-risk-analysis.service';
import { NarrativeModelClient, BedrockNarrativeClient } from './ai-risk-analysis/bedrock-narrative.client';
import { AnalysisRepository } from '../repositories/analysis.repository';
import { MetricsWindowOptions } from '../utils/cloudwatch-metrics-window';
import { loadConfig } from '../config/application-config';
import { logger } from '../utils/logger';
import { parseArnLocation } from '../utils/arn-location';
import { recordMetric } from '../utils/metrics';

const DEFAULT_FUNCTION_CONCURRENCY = 5;

/**
 * The shape of each AWS-calling collaborator `AnalysisOrchestratorService`
 * needs — as interfaces, not the concrete service classes, so a caller can
 * substitute a different implementation entirely (see
 * `demo/demo-services.ts`) while the orchestrator itself stays completely
 * unaware that "demo mode" exists as a concept: it only ever sees "something
 * that discovers functions", "something that resolves dependencies", and so
 * on. `LambdaDiscoveryService`/`DependencyDiscoveryService`/`CloudWatchService`/
 * `ResilienceAnalyzerService` already satisfy these structurally — no change
 * to those classes was needed.
 */
export interface LambdaDiscoverer {
  discoverFunctions(scope?: AnalysisScope, options?: DiscoverFunctionsOptions): Promise<LambdaFunctionConfig[]>;
}
export interface DependencyDiscoverer {
  resolveDependencies(functionConfig: LambdaFunctionConfig, options?: ResolveDependenciesOptions): Promise<DependencyRecord[]>;
}
export interface MetricsProvider {
  getFunctionMetrics(identity: FunctionIdentity, options?: MetricsWindowOptions): Promise<FunctionMetricsSummary>;
}
export interface DependencyHealthProvider {
  getHealthSnapshots(
    dependencies: DependencyIdentity[],
    options?: MetricsWindowOptions,
  ): Promise<Map<string, DependencyHealthSnapshot>>;
}
export interface ResilienceAnalyzer {
  analyze(functionConfig: LambdaFunctionConfig, dependencies: DependencyRecord[]): Promise<ResilienceAssessment>;
}

export interface AnalysisOrchestratorDependencies {
  lambdaDiscovery: LambdaDiscoverer;
  dependencyDiscovery: DependencyDiscoverer;
  cloudWatch: MetricsProvider;
  dependencyHealth: DependencyHealthProvider;
  resilienceAnalyzer: ResilienceAnalyzer;
  riskEngine: RiskEngineService;
  repository: AnalysisRepository;
  /** Undefined means Bedrock is unavailable/unconfigured — every function then gets the deterministic template analysis, regardless of `AnalysisOptions.enableNarrative`. */
  narrativeModelClient?: NarrativeModelClient;
  bedrockModelId?: string;
  /**
   * Pre-built override, used for every function regardless of the job's
   * `enableNarrative` flag — mainly a testing seam; real callers should
   * leave this unset and configure `narrativeModelClient`/`bedrockModelId`
   * instead, so each job's own `enableNarrative` choice is respected.
   */
  aiRiskAnalysis?: AiRiskAnalysisService;
}

interface FunctionAnalysisOutcome {
  succeeded: boolean;
  dependencies: DependencyRecord[];
  risk?: RiskScoreResult;
}

interface GraphInput {
  functionConfig: LambdaFunctionConfig;
  dependencies: DependencyRecord[];
  riskLevel?: RiskTier;
  /** Which configured region this function was discovered in — see `buildDependencyGraph`. */
  region: string;
}

/** The region-scoped services one region's worth of the per-function pipeline runs against — see `runAnalysis`'s region loop. */
interface RegionServices {
  dependencyDiscovery: DependencyDiscoverer;
  cloudWatch: MetricsProvider;
  resilienceAnalyzer: ResilienceAnalyzer;
}

/**
 * Runs the full analysis workflow for one `AnalysisJob` (docs/design/DESIGN.md §5 "Risk
 * analysis pipeline", §5.1 "Aggregate + Rollup"): discovers the account's
 * Lambda functions, then for each one — triggers/dependencies, Lambda
 * metrics, dependency metrics, resilience controls, the deterministic risk
 * score, and AI-generated recommendations — storing each function's result
 * as soon as it's ready, then builds and stores the account-wide dependency
 * graph, then finalizes the job record.
 *
 * Every stage logs its own progress and errors (function/stage-scoped log
 * context throughout). A failure analyzing one function is caught, logged,
 * and recorded as that function's own `FAILED`/`PARTIAL` result — it never
 * aborts analysis of the remaining functions (spec FR-OPS-4); only Lambda
 * *function discovery itself* failing outright aborts the whole job, since
 * without a function list there is nothing left to analyze.
 *
 * Not yet wired into a handler — see docs/architecture.md. In the target
 * architecture (docs/design/DESIGN.md §1) this runs inside a Step Functions Distributed
 * Map, one execution per function; `functionConcurrency` here is a stand-in
 * bound on parallel AWS API calls until that orchestration exists.
 */
/** The four region-scoped dependencies — everything else in `AnalysisOrchestratorDependencies` is shared across every region in a job. */
type RegionScopedDependencyKey = 'lambdaDiscovery' | 'dependencyDiscovery' | 'cloudWatch' | 'resilienceAnalyzer';

export class AnalysisOrchestratorService {
  private readonly deps: Omit<AnalysisOrchestratorDependencies, RegionScopedDependencyKey>;
  /**
   * The raw, possibly-`undefined` region-scoped overrides from the
   * constructor's `deps` argument — kept separate from `this.deps` (instead
   * of eagerly defaulting them once, the way the region-independent
   * dependencies are) because a real `LambdaDiscoveryService`/
   * `DependencyDiscoveryService`/`CloudWatchService`/`ResilienceAnalyzerService`
   * must be constructed *per region* (see `runAnalysis`'s region loop) —
   * there is no single correct instance to build once at construction time.
   * A test override, by contrast, is a mock that doesn't care which region
   * it's asked about, so the same override instance is reused for every
   * region.
   */
  private readonly regionOverrides: Partial<Pick<AnalysisOrchestratorDependencies, RegionScopedDependencyKey>>;

  constructor(deps: Partial<AnalysisOrchestratorDependencies> = {}, private readonly functionConcurrency = DEFAULT_FUNCTION_CONCURRENCY) {
    const bedrockModelId = deps.bedrockModelId ?? loadConfig().bedrockModelId;
    this.deps = {
      dependencyHealth: deps.dependencyHealth ?? new DependencyHealthService(),
      riskEngine: deps.riskEngine ?? new RiskEngineService(),
      repository: deps.repository ?? new AnalysisRepository(),
      narrativeModelClient: deps.narrativeModelClient ?? (bedrockModelId ? new BedrockNarrativeClient(bedrockModelId) : undefined),
      bedrockModelId,
      aiRiskAnalysis: deps.aiRiskAnalysis,
    };
    this.regionOverrides = {
      lambdaDiscovery: deps.lambdaDiscovery,
      dependencyDiscovery: deps.dependencyDiscovery,
      cloudWatch: deps.cloudWatch,
      resilienceAnalyzer: deps.resilienceAnalyzer,
    };
  }

  private lambdaDiscoveryFor(region: string): LambdaDiscoverer {
    return this.regionOverrides.lambdaDiscovery ?? new LambdaDiscoveryService(undefined, region);
  }

  private regionServicesFor(region: string): RegionServices {
    return {
      dependencyDiscovery: this.regionOverrides.dependencyDiscovery ?? new DependencyDiscoveryService(undefined, undefined, region),
      cloudWatch: this.regionOverrides.cloudWatch ?? new CloudWatchService(undefined, region),
      resilienceAnalyzer: this.regionOverrides.resilienceAnalyzer ?? new ResilienceAnalyzerService(undefined, undefined, undefined, undefined, region),
    };
  }

  /**
   * Iterates `job.regions` — discover Lambda functions, discover
   * dependencies, collect metrics, once per region (see
   * docs/analysis-orchestration.md) — running the same per-function
   * pipeline as a single-region job for every function found in every
   * region. One region's discovery failing is isolated exactly the way one
   * function's failure already is (spec FR-OPS-4): logged, that region
   * contributes nothing, and the loop continues with the rest. Only when
   * *every* region's discovery fails is there nothing left to analyze at
   * all, matching the original single-region "discovery failed -> FAILED"
   * behavior.
   */
  async runAnalysis(job: AnalysisJob): Promise<AnalysisJob> {
    const analysisId = job.analysisId;
    const startedAt = Date.now();
    logger.info('Analysis started', { analysisId, accountId: job.accountId, regions: job.regions });
    recordMetric('AnalysisStarted', 1, 'Count', {
      context: { analysisId, accountId: job.accountId, regions: job.regions },
    });

    const runningJob: AnalysisJob = { ...job, status: 'RUNNING', updatedAt: new Date().toISOString() };
    await this.tryPersistJob(runningJob);

    const aiRiskAnalysis = this.resolveAiRiskAnalysisService(job);
    const graphInputs: GraphInput[] = [];
    let totalFunctions = 0;
    let completedCount = 0;
    let failedCount = 0;
    let regionsWithFailedDiscovery = 0;

    for (const region of job.regions) {
      let functions: LambdaFunctionConfig[];
      try {
        functions = await this.lambdaDiscoveryFor(region).discoverFunctions(job.scope, {
          includeUnredactedEnvVars: job.options?.includeUnredactedEnvVars,
        });
        logger.info('Discovered Lambda functions', { analysisId, region, count: functions.length });
      } catch (error) {
        regionsWithFailedDiscovery++;
        const message = errorMessage(error);
        logger.error('Lambda function discovery failed for region; continuing with remaining regions', {
          analysisId,
          region,
          error: message,
        });
        recordMetric('AWSAPIErrors', 1, 'Count', {
          dimensions: { Region: region, Source: 'LambdaDiscovery' },
          context: { analysisId, accountId: job.accountId, error: message },
        });
        continue;
      }

      if (functions.length === 0) {
        logger.warn('No Lambda functions matched the requested scope in region', { analysisId, region });
        continue;
      }

      totalFunctions += functions.length;
      const regionServices = this.regionServicesFor(region);

      await this.mapWithConcurrency(functions, this.functionConcurrency, async (functionConfig) => {
        const outcome = await this.analyzeFunction(job, functionConfig, aiRiskAnalysis, region, regionServices);
        graphInputs.push({ functionConfig, dependencies: outcome.dependencies, riskLevel: outcome.risk?.riskLevel, region });
        if (outcome.succeeded) {
          completedCount++;
        } else {
          failedCount++;
        }
      });
    }

    await this.buildAndStoreDependencyGraph(job.accountId, analysisId, graphInputs);

    const status: AnalysisStatus =
      completedCount === 0 && failedCount === 0 && regionsWithFailedDiscovery === job.regions.length
        ? 'FAILED' // every configured region's discovery failed outright — nothing could be analyzed
        : failedCount === 0 && regionsWithFailedDiscovery === 0
          ? 'COMPLETED' // everything attempted succeeded, no region was entirely unreachable
          : completedCount > 0
            ? 'PARTIAL'
            : 'FAILED';
    return this.finalize(runningJob, status, completedCount, failedCount, totalFunctions, startedAt);
  }

  /**
   * The full per-function pipeline: dependency discovery, Lambda metrics,
   * dependency metrics, resilience detection, risk scoring, AI
   * recommendations, and storage. Risk scoring is the dividing line for
   * this function's outcome: anything failing before a risk score exists
   * means there is nothing meaningful to report, so the function is
   * recorded `FAILED`; a failure generating the AI analysis *after* a valid
   * risk score exists is recorded `PARTIAL` instead of discarding the
   * (still fully valid) deterministic score.
   */
  private async analyzeFunction(
    job: AnalysisJob,
    functionConfig: LambdaFunctionConfig,
    aiRiskAnalysis: AiRiskAnalysisService,
    region: string,
    regionServices: RegionServices,
  ): Promise<FunctionAnalysisOutcome> {
    const analysisId = job.analysisId;
    const functionArn = functionConfig.functionArn;
    const logCtx = { analysisId, functionArn, region };
    const windowOptions = this.metricsWindowOptions(job);

    const dependencies = await this.discoverDependencies(job, functionConfig, regionServices, region, logCtx);

    let metrics: FunctionMetricsSummary;
    let dependencyHealth: DependencyHealthSnapshot[];
    let resilience: ResilienceAssessment;
    let risk: RiskScoreResult;
    try {
      metrics = await regionServices.cloudWatch.getFunctionMetrics(
        { functionArn, functionName: functionConfig.functionName },
        windowOptions,
      );
      logger.info('Retrieved Lambda metrics', { ...logCtx, status: metrics.status, hasInvocations: metrics.hasInvocations });

      const identities = dedupeDependencyIdentities(dependencies);
      const healthMap = await this.deps.dependencyHealth.getHealthSnapshots(identities, windowOptions);
      dependencyHealth = Array.from(healthMap.values());
      logger.info('Retrieved dependency metrics', {
        ...logCtx,
        dependencyCount: identities.length,
        snapshotCount: dependencyHealth.length,
      });

      resilience = await regionServices.resilienceAnalyzer.analyze(functionConfig, dependencies);
      logger.info('Detected resilience mechanisms', {
        ...logCtx,
        implemented: resilience.implementedControls.length,
        missing: resilience.missingControls.length,
      });

      risk = this.deps.riskEngine.score(functionConfig, dependencies, metrics, dependencyHealth, resilience);
      logger.info('Calculated deterministic risk score', {
        ...logCtx,
        riskScore: risk.overallRiskScore,
        riskLevel: risk.riskLevel,
      });
    } catch (error) {
      const message = errorMessage(error);
      logger.error('Function analysis failed before a risk score could be produced', { ...logCtx, error: message });
      recordMetric('AWSAPIErrors', 1, 'Count', {
        dimensions: { Region: region, Source: 'MetricsOrResilience' },
        context: { ...logCtx, accountId: job.accountId, error: message },
      });
      await this.tryStoreResult(
        {
          analysisId,
          functionArn,
          functionName: functionConfig.functionName,
          config: functionConfig,
          dependencies,
          analysisStatus: 'FAILED',
          errorReason: message,
        },
        logCtx,
      );
      recordMetric('FunctionsAnalyzed', 1, 'Count', {
        dimensions: { Region: region },
        context: { ...logCtx, accountId: job.accountId },
      });
      return { succeeded: false, dependencies };
    }

    let aiAnalysis: AiRiskAnalysisResult | undefined;
    try {
      aiAnalysis = await aiRiskAnalysis.analyze(functionConfig, dependencies, metrics, dependencyHealth, resilience, risk);
      logger.info('Generated AI recommendations', {
        ...logCtx,
        narrativeSource: aiAnalysis.narrativeSource,
        recommendationCount: aiAnalysis.recommendations.length,
      });
    } catch (error) {
      const message = errorMessage(error);
      logger.error('AI recommendation generation failed; continuing with the deterministic risk score only', {
        ...logCtx,
        error: message,
      });
      recordMetric('AIAnalysisFailures', 1, 'Count', {
        dimensions: { Region: region },
        context: { ...logCtx, accountId: job.accountId, error: message },
      });
    }

    const result: FunctionAnalysisResult = {
      analysisId,
      functionArn,
      functionName: functionConfig.functionName,
      config: functionConfig,
      dependencies,
      metrics,
      dependencyHealth,
      risk,
      aiAnalysis,
      analysisStatus: aiAnalysis ? 'COMPLETE' : 'PARTIAL',
      ...(aiAnalysis ? {} : { errorReason: 'AI recommendation generation failed; the deterministic risk score is still valid.' }),
    };
    const stored = await this.tryStoreResult(result, logCtx);
    recordMetric('FunctionsAnalyzed', 1, 'Count', {
      dimensions: { Region: region },
      context: { ...logCtx, accountId: job.accountId },
    });
    return { succeeded: stored, dependencies, risk };
  }

  private async discoverDependencies(
    job: AnalysisJob,
    functionConfig: LambdaFunctionConfig,
    regionServices: RegionServices,
    region: string,
    logCtx: Record<string, unknown>,
  ): Promise<DependencyRecord[]> {
    try {
      const dependencies = await regionServices.dependencyDiscovery.resolveDependencies(functionConfig, {
        enableSourceCodeAnalysis: job.options?.enableSourceCodeAnalysis,
      });
      const inboundCount = dependencies.filter((d) => d.direction === 'INBOUND_TRIGGER').length;
      logger.info('Discovered triggers', { ...logCtx, count: inboundCount });
      logger.info('Discovered downstream dependencies', { ...logCtx, count: dependencies.length - inboundCount });
      recordMetric('DependenciesDiscovered', dependencies.length, 'Count', {
        dimensions: { Region: region },
        context: { ...logCtx, accountId: job.accountId },
      });
      return dependencies;
    } catch (error) {
      // DependencyDiscoveryService already isolates each individual resolver's
      // failures internally and never throws in practice; this only guards
      // against something unexpected in the orchestrator's own wiring, so the
      // function still proceeds through the rest of the pipeline with no
      // known dependencies rather than being aborted outright.
      const message = errorMessage(error);
      logger.error('Dependency discovery failed for function; continuing with no known dependencies', {
        ...logCtx,
        error: message,
      });
      recordMetric('AWSAPIErrors', 1, 'Count', {
        dimensions: { Region: region, Source: 'DependencyDiscovery' },
        context: { ...logCtx, accountId: job.accountId, error: message },
      });
      return [];
    }
  }

  private async tryStoreResult(result: FunctionAnalysisResult, logCtx: Record<string, unknown>): Promise<boolean> {
    try {
      await this.deps.repository.putFunctionAnalysisResult(result.analysisId, result);
      logger.info('Stored analysis result', { ...logCtx, analysisStatus: result.analysisStatus });
      return result.analysisStatus !== 'FAILED';
    } catch (error) {
      const message = errorMessage(error);
      logger.error('Failed to store analysis result', { ...logCtx, error: message });
      recordMetric('AWSAPIErrors', 1, 'Count', {
        dimensions: { Source: 'DynamoDB' },
        context: { ...logCtx, error: message },
      });
      return false;
    }
  }

  private async buildAndStoreDependencyGraph(accountId: string, analysisId: string, inputs: GraphInput[]): Promise<void> {
    const graph = this.buildDependencyGraph(accountId, analysisId, inputs);
    try {
      await this.deps.repository.putDependencyGraph(analysisId, graph);
      logger.info('Stored dependency graph', { analysisId, nodeCount: graph.nodes.length, edgeCount: graph.edges.length });
    } catch (error) {
      const message = errorMessage(error);
      logger.error('Failed to store dependency graph', { analysisId, error: message });
      recordMetric('AWSAPIErrors', 1, 'Count', {
        dimensions: { Source: 'DynamoDB' },
        context: { analysisId, accountId, error: message },
      });
    }
  }

  /**
   * Built once, after every function's dependencies (and, where the
   * function was successfully risk-scored, its risk tier) are known —
   * matching docs/design/DESIGN.md §5.1's Aggregate + Rollup step, and the graph shape
   * in docs/api-contract.md: one node per analyzed function, one node per
   * distinct dependency target, one edge per `DependencyRecord`.
   *
   * Every node carries `accountId`/`region` (see
   * `DependencyGraphNode.accountId`/`.region`): for an analyzed function's
   * own LAMBDA node, that's exactly the account/region it was discovered
   * in — `job.accountId` and the region `runAnalysis`'s loop was iterating
   * when it found that function, both known with certainty. For a
   * dependency target node, it's parsed from the target's own ARN
   * (`utils/arn-location.ts`) — dependencies aren't guaranteed to live in
   * the same region as the function that references them (e.g. a
   * cross-region EventBridge rule target) — falling back to the discovering
   * function's own account/region only for the few ARN shapes that don't
   * encode one at all (S3 bucket ARNs, notably).
   */
  private buildDependencyGraph(accountId: string, analysisId: string, inputs: GraphInput[]): DependencyGraph {
    const nodes = new Map<string, DependencyGraphNode>();
    const edges: DependencyGraphEdge[] = [];

    for (const { functionConfig, riskLevel, region } of inputs) {
      nodes.set(functionConfig.functionArn, {
        id: functionConfig.functionArn,
        type: 'LAMBDA',
        label: functionConfig.functionName,
        accountId,
        region,
        ...(riskLevel ? { riskTier: riskLevel } : {}),
      });
    }

    for (const { functionConfig, dependencies, region } of inputs) {
      for (const dep of dependencies) {
        if (!nodes.has(dep.targetId)) {
          const isLambda = dep.targetType === 'LAMBDA';
          const location = parseArnLocation(dep.targetId);
          nodes.set(dep.targetId, {
            id: dep.targetId,
            type: isLambda ? 'LAMBDA' : 'AWS_SERVICE',
            label: deriveGraphLabel(dep.targetId),
            accountId: location.accountId ?? accountId,
            region: location.region ?? region,
            ...(isLambda ? {} : { serviceType: dep.targetType }),
          });
        }
        edges.push(
          dep.direction === 'INBOUND_TRIGGER'
            ? { source: dep.targetId, target: functionConfig.functionArn, direction: 'INBOUND_TRIGGER' }
            : { source: functionConfig.functionArn, target: dep.targetId, direction: 'OUTBOUND_CALL' },
        );
      }
    }

    return { analysisId, nodes: Array.from(nodes.values()), edges };
  }

  private async finalize(
    job: AnalysisJob,
    status: AnalysisStatus,
    completedCount: number,
    failedCount: number,
    totalFunctions: number,
    startedAt: number,
  ): Promise<AnalysisJob> {
    const finalJob: AnalysisJob = {
      ...job,
      status,
      totalFunctions,
      completedCount,
      failedCount,
      updatedAt: new Date().toISOString(),
    };
    await this.tryPersistJob(finalJob);
    logger.info('Analysis finished', { analysisId: job.analysisId, status, totalFunctions, completedCount, failedCount });

    const metricContext = {
      analysisId: job.analysisId,
      accountId: job.accountId,
      regions: job.regions,
      status,
      totalFunctions,
      completedCount,
      failedCount,
    };
    // COMPLETED and PARTIAL both mean the job produced usable output; only FAILED means nothing did.
    recordMetric(status === 'FAILED' ? 'AnalysisFailed' : 'AnalysisCompleted', 1, 'Count', { context: metricContext });
    recordMetric('AnalysisDuration', Date.now() - startedAt, 'Milliseconds', { context: metricContext });

    return finalJob;
  }

  private async tryPersistJob(job: AnalysisJob): Promise<void> {
    try {
      await this.deps.repository.putAnalysisJob(job);
    } catch (error) {
      const message = errorMessage(error);
      logger.error('Failed to persist analysis job', { analysisId: job.analysisId, status: job.status, error: message });
      recordMetric('AWSAPIErrors', 1, 'Count', {
        dimensions: { Source: 'DynamoDB' },
        context: { analysisId: job.analysisId, accountId: job.accountId, status: job.status, error: message },
      });
    }
  }

  private metricsWindowOptions(job: AnalysisJob): MetricsWindowOptions | undefined {
    const lookbackDays = job.options?.lookbackDays;
    return lookbackDays !== undefined ? { lookbackHours: lookbackDays * 24 } : undefined;
  }

  /** Bedrock is only used for a given job when both the job opts in and a model client is actually configured. */
  private resolveAiRiskAnalysisService(job: AnalysisJob): AiRiskAnalysisService {
    if (this.deps.aiRiskAnalysis) {
      return this.deps.aiRiskAnalysis;
    }
    if (job.options?.enableNarrative && this.deps.narrativeModelClient) {
      return new AiRiskAnalysisService(this.deps.narrativeModelClient, this.deps.bedrockModelId);
    }
    return new AiRiskAnalysisService();
  }

  /** Bounds parallel per-function pipelines, mirroring `LambdaDiscoveryService`'s own concurrency bound. */
  private async mapWithConcurrency<T>(items: T[], limit: number, fn: (item: T) => Promise<void>): Promise<void> {
    let cursor = 0;
    const workerCount = Math.max(1, Math.min(limit, items.length));
    const workers = Array.from({ length: workerCount }, async () => {
      while (cursor < items.length) {
        const current = cursor++;
        await fn(items[current]);
      }
    });
    await Promise.all(workers);
  }
}

function dedupeDependencyIdentities(dependencies: DependencyRecord[]): DependencyIdentity[] {
  const seen = new Map<string, DependencyIdentity>();
  for (const d of dependencies) {
    if (!seen.has(d.targetId)) {
      seen.set(d.targetId, { targetType: d.targetType, targetId: d.targetId });
    }
  }
  return Array.from(seen.values());
}

/** ARN (or other structured id) -> a short, human-readable label, matching docs/api-contract.md's graph examples. */
function deriveGraphLabel(targetId: string): string {
  const afterSlash = targetId.includes('/') ? targetId.slice(targetId.lastIndexOf('/') + 1) : targetId;
  return afterSlash.includes(':') ? afterSlash.slice(afterSlash.lastIndexOf(':') + 1) : afterSlash;
}

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}
