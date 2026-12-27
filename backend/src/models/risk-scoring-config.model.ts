import { RiskTier } from './risk-result.model';

/**
 * The 12 factors named in the risk-scoring design brief. Used as
 * `RiskFactor.factor` so every breakdown entry is one of exactly these.
 */
export type RiskFactorId =
  | 'ERROR_RATE'
  | 'THROTTLE_RATE'
  | 'DEPENDENCY_COUNT'
  | 'SYNCHRONOUS_DEPENDENCY_RATIO'
  | 'DEPENDENCY_HEALTH'
  | 'MISSING_DLQ'
  | 'MISSING_RETRY_CONFIG'
  | 'TIMEOUT_HYGIENE'
  | 'DURATION_TIMEOUT_RATIO'
  | 'DIRECT_SERVICE_COUPLING'
  | 'HIGH_FAN_OUT'
  | 'SINGLE_POINT_OF_FAILURE';

export interface ErrorRateFactorConfig {
  maxContribution: number;
  /** errorRatePercent at or above which this factor contributes its max. */
  saturationPercent: number;
}

export interface ThrottleRateFactorConfig {
  maxContribution: number;
  /** throttleRatePercent at or above which this factor contributes its max. */
  saturationPercent: number;
}

export interface DependencyCountFactorConfig {
  maxContribution: number;
  /** Points added per unique outbound dependency, before capping at maxContribution. */
  pointsPerDependency: number;
}

export interface SynchronousDependencyRatioFactorConfig {
  maxContribution: number;
}

export interface DependencyHealthFactorConfig {
  maxContribution: number;
  /** Points added per dependency found "unhealthy" (see unhealthyThresholds), before capping. */
  pointsPerUnhealthyDependency: number;
  /** CloudWatch metric name -> the value at/above which that metric marks its dependency unhealthy. */
  unhealthyThresholds: Record<string, number>;
}

export interface MissingDlqFactorConfig {
  /** Flat penalty applied when the factor is applicable (see docs/risk-scoring.md) and no DLQ/failure destination exists. */
  maxContribution: number;
}

export interface MissingRetryConfigFactorConfig {
  /** Flat penalty applied when the function has an event source mapping trigger configured with zero retry attempts. */
  maxContribution: number;
}

export interface TimeoutHygieneFactorConfig {
  /** Points if timeoutSeconds is at/above the platform maximum. */
  atPlatformMaxPenalty: number;
  /** Points if timeoutSeconds is at/below the unmodified AWS default (a "never tuned" smell). */
  atUnmodifiedDefaultPenalty: number;
  platformMaxTimeoutSeconds: number;
  defaultTimeoutSeconds: number;
}

export interface DurationTimeoutRatioFactorConfig {
  maxContribution: number;
  /** duration/timeout ratio at which this factor starts contributing (below this, contribution is 0). */
  rampStartRatio: number;
  /** duration/timeout ratio at which this factor reaches its max contribution. */
  rampEndRatio: number;
}

export interface DirectServiceCouplingFactorConfig {
  maxContribution: number;
  /** Points added per synchronous dependency on one of targetTypes, before capping. */
  pointsPerDependency: number;
  /** Dependency target types treated as "direct, hard-to-abstract" data-plane/secret-store coupling. */
  targetTypes: string[];
}

export interface HighFanOutTier {
  /** This tier applies when the unique outbound dependency count is >= this value. */
  minDependencyCount: number;
  contribution: number;
}

export interface HighFanOutFactorConfig {
  /** Evaluated highest-threshold-first; the first matching tier's contribution is used. */
  tiers: HighFanOutTier[];
}

export interface SinglePointOfFailureFactorConfig {
  /** Flat penalty applied when the SPOF condition is met (see docs/risk-scoring.md). */
  maxContribution: number;
}

export interface RiskScoringWeights {
  errorRate: ErrorRateFactorConfig;
  throttleRate: ThrottleRateFactorConfig;
  dependencyCount: DependencyCountFactorConfig;
  synchronousDependencyRatio: SynchronousDependencyRatioFactorConfig;
  dependencyHealth: DependencyHealthFactorConfig;
  missingDlq: MissingDlqFactorConfig;
  missingRetryConfig: MissingRetryConfigFactorConfig;
  timeoutHygiene: TimeoutHygieneFactorConfig;
  durationTimeoutRatio: DurationTimeoutRatioFactorConfig;
  directServiceCoupling: DirectServiceCouplingFactorConfig;
  highFanOut: HighFanOutFactorConfig;
  singlePointOfFailure: SinglePointOfFailureFactorConfig;
}

export interface RiskTierThreshold {
  tier: RiskTier;
  minScore: number;
  maxScore: number;
}

/**
 * A complete, versioned, human-readable scoring model — the artifact spec
 * FR-RISK-2 calls for ("versioned, human-readable configuration... not
 * hardcoded"). `backend/src/config/risk-scoring-model.ts` holds the
 * concrete, currently-effective instance; this type is its schema.
 */
export interface RiskScoringModel {
  version: string;
  effectiveFrom: string;
  weights: RiskScoringWeights;
  /** Must partition [0, 100] into exactly the four tiers with no gaps or overlaps. */
  tierThresholds: RiskTierThreshold[];
}
