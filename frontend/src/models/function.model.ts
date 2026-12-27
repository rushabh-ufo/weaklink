/**
 * Frontend-only models for /analysis/{analysisId}/functions* endpoints.
 * Independently defined from the backend's models — see docs/api-contract.md.
 */
export type RiskTier = 'LOW' | 'MEDIUM' | 'HIGH' | 'CRITICAL';

export type FunctionAnalysisStatus = 'COMPLETE' | 'PARTIAL' | 'FAILED';

/**
 * One row of `GET /analysis/{analysisId}/functions` — everything the
 * dashboard's summary table needs for one function. `riskTier`/`riskScore`
 * are absent (not null) when `analysisStatus` is `FAILED`.
 */
export interface FunctionSummary {
  functionArn: string;
  functionName: string;
  analysisStatus: FunctionAnalysisStatus;
  runtime: string;
  dependencyCount: number;
  dependencyTargetTypes: string[];
  /** null when metrics weren't retrieved, or the function had no invocations in the lookback window. */
  errorRatePercent: number | null;
  throttleRatePercent: number | null;
  riskTier?: RiskTier;
  riskScore?: number;
}

export interface DependencyRecord {
  targetType: string;
  targetId: string;
  direction: 'INBOUND_TRIGGER' | 'OUTBOUND_CALL';
  confidence: 'HIGH' | 'MEDIUM' | 'LOW';
  discoveryMethods: string[];
}

export interface FunctionMetrics {
  status: 'OK' | 'UNAVAILABLE';
  hasInvocations: boolean;
  invocations: number;
  errors: number;
  throttles: number;
  errorRatePercent: number | null;
  throttleRatePercent: number | null;
  durationAvgMs: number | null;
  durationP95Ms: number | null;
  concurrentExecutionsMax: number;
}

export interface DependencyHealthMetric {
  name: string;
  stat: string;
  value: number | null;
  status: 'OK' | 'UNAVAILABLE';
  reason?: string;
}

export interface DependencyHealthSnapshot {
  targetType: string;
  targetId: string;
  metrics: DependencyHealthMetric[];
}

export interface RiskFactor {
  factor: string;
  rawValue: string | number | boolean;
  maxContribution: number;
  weightedContribution: number;
  explanation: string;
}

export interface ResilienceControl {
  category: string;
  label: string;
  scope: string;
}

export interface RiskScore {
  overallRiskScore: number;
  riskLevel: RiskTier;
  scoringModelVersion: string;
  factorBreakdown: RiskFactor[];
  resilienceMechanisms: {
    implementedControls: ResilienceControl[];
    missingControls: ResilienceControl[];
  };
}

export interface AiFailureScenario {
  title: string;
  description: string;
}

export interface AiRecommendation {
  title: string;
  description: string;
  severity: RiskTier;
  affectedDependency: string;
  suggestedAWSService: string;
  reason: string;
}

export interface AiAnalysis {
  summary: string;
  failureScenarios: AiFailureScenario[];
  recommendations: AiRecommendation[];
  narrativeSource: 'bedrock' | 'template';
}

export interface FunctionConfigSummary {
  runtime: string;
  memorySizeMb: number;
  timeoutSeconds: number;
  architectures: string[];
  handler?: string;
  packageType: string;
  reservedConcurrency?: number;
}

/** `GET /analysis/{analysisId}/functions/{functionArn}` — full detail for one function. */
export interface FunctionDetail {
  analysisId: string;
  functionArn: string;
  functionName: string;
  analysisStatus: FunctionAnalysisStatus;
  errorReason?: string;
  config: FunctionConfigSummary;
  dependencies: DependencyRecord[];
  metrics?: FunctionMetrics;
  dependencyHealth?: DependencyHealthSnapshot[];
  risk?: RiskScore;
  aiAnalysis?: AiAnalysis;
}
