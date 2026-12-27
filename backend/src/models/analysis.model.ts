import { DependencyRecord } from './dependency.model';
import { LambdaFunctionConfig } from './lambda-function.model';
import { RiskScoreResult, RiskTier } from './risk-result.model';
import { AiRiskAnalysisResult } from './ai-risk-analysis.model';
import { FunctionMetricsSummary } from './lambda-metrics.model';
import { DependencyHealthSnapshot } from './dependency-health.model';

export type AnalysisStatus = 'PENDING' | 'RUNNING' | 'COMPLETED' | 'PARTIAL' | 'FAILED';

export interface AnalysisScope {
  namePrefix?: string;
  tags?: Record<string, string>;
  functionArns?: string[];
}

export interface AnalysisOptions {
  lookbackDays?: number;
  includeUnredactedEnvVars?: boolean;
  enableNarrative?: boolean;
  /**
   * Downloads each function's deployment package (where permissions allow)
   * and statically scans it for AWS SDK call sites — never executed.
   * Optional and off by default: it's the slowest, most expensive discovery
   * method (a download + zip scan per function), so it must be explicitly
   * requested per scan. See docs/dependency-discovery.md.
   */
  enableSourceCodeAnalysis?: boolean;
  /**
   * Runs this job against built-in synthetic demo data instead of a real AWS
   * account — no AWS credentials, `TargetEnvironmentRoleArn`, or network
   * access needed. Discovery/dependencies/metrics/resilience are all
   * pre-canned (`backend/src/demo/`), but risk scoring and AI recommendation
   * generation run through the exact same `RiskEngineService`/
   * `AiRiskAnalysisService` a real analysis uses — see docs/demo-mode.md.
   * `accountId`/`regions` still apply (labeling the job/graph only); when
   * omitted, `start-analysis` fills in a fixed demo account id and region so
   * a caller can start a demo with `{ options: { demo: true } }` alone.
   */
  demo?: boolean;
}

export interface AnalysisJob {
  analysisId: string;
  accountId: string;
  /**
   * Every AWS region this job analyzes, in the order they're processed.
   * `AnalysisOrchestratorService.runAnalysis` iterates this list — discover
   * Lambda functions, discover dependencies, collect metrics — once per
   * region, isolated the same way per-function failures already are: one
   * region's discovery failing doesn't abort the others (see
   * docs/analysis-orchestration.md). At least one region is required.
   */
  regions: string[];
  status: AnalysisStatus;
  scope?: AnalysisScope;
  options?: AnalysisOptions;
  totalFunctions: number;
  completedCount: number;
  failedCount: number;
  createdAt: string;
  updatedAt: string;
}

export interface FunctionAnalysisResult {
  analysisId: string;
  functionArn: string;
  functionName: string;
  config: LambdaFunctionConfig;
  dependencies: DependencyRecord[];
  /** Absent only when `analysisStatus` is `FAILED` and the failure happened before metrics could be fetched. */
  metrics?: FunctionMetricsSummary;
  /** Health snapshots for this function's own discovered dependencies (§ dependency-health.service.ts); absent under the same condition as `metrics`. */
  dependencyHealth?: DependencyHealthSnapshot[];
  /** Absent only when `analysisStatus` is `FAILED` — a stage upstream of risk scoring itself failed. */
  risk?: RiskScoreResult;
  /**
   * Absent when `analysisStatus` is `FAILED`, and also — distinctly — when
   * it's `PARTIAL`: risk scoring succeeded (see `risk`) but AI recommendation
   * generation itself threw (a bug/misconfiguration; `AiRiskAnalysisService`
   * already falls back to a deterministic template for an unavailable/invalid
   * model, so this should be rare — see docs/ai-risk-analysis.md).
   */
  aiAnalysis?: AiRiskAnalysisResult;
  analysisStatus: 'COMPLETE' | 'PARTIAL' | 'FAILED';
  errorReason?: string;
}

/**
 * The lightweight projection `AnalysisRepository.getRiskSummaries` returns
 * for the "all Lambda risks in this analysis" access pattern — only
 * functions that were successfully risk-scored (`COMPLETE`/`PARTIAL`) have
 * one; a `FAILED` function has no risk to summarize.
 */
export interface FunctionRiskSummary {
  functionArn: string;
  functionName: string;
  riskTier: RiskTier;
  riskScore: number;
}
