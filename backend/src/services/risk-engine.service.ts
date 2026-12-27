import { LambdaFunctionConfig } from '../models/lambda-function.model';
import { DependencyRecord, DependencyTargetType } from '../models/dependency.model';
import { DependencyHealthSnapshot } from '../models/dependency-health.model';
import { RiskFactor, RiskScoreResult } from '../models/risk-result.model';
import { RiskScoringModel } from '../models/risk-scoring-config.model';
import { ResilienceAssessment } from '../models/resilience.model';
import { FunctionMetricsSummary } from './cloudwatch.service';
import { classifyRiskTier } from './risk-scoring/classify-risk-tier';
import { RISK_SCORING_MODEL_V1 } from '../config/risk-scoring-model';

/**
 * Target types classified as "synchronous" — the function blocks on, and
 * uses, the response — vs. everything else, treated as "asynchronous"
 * (fire-and-forget; the target absorbs backpressure). A documented default
 * heuristic based on target type (see docs/risk-scoring.md factor 4), not a
 * detected invocation mode.
 */
export const SYNCHRONOUS_TARGET_TYPES = new Set<DependencyTargetType>([
  'DYNAMODB',
  'S3',
  'SECRETS_MANAGER',
  'SSM_PARAMETER',
  'API_GATEWAY',
  'LAMBDA',
  'STEP_FUNCTIONS',
]);

function round2(value: number): number {
  return Math.round(value * 100) / 100;
}

function dedupeByTargetId(records: DependencyRecord[]): DependencyRecord[] {
  const seen = new Map<string, DependencyRecord>();
  for (const record of records) {
    if (!seen.has(record.targetId)) {
      seen.set(record.targetId, record);
    }
  }
  return Array.from(seen.values());
}

/**
 * Computes the deterministic Dependency Risk Score (0–100) and tier for one
 * function — the full algorithm and rationale for every weight are in
 * docs/risk-scoring.md; this class is its executable form. Every method
 * below is a pure function of its arguments: no AWS calls, no randomness,
 * and — per spec — no LLM anywhere in the numeric path, so the same inputs
 * always produce the same score, and every point in it traces to one
 * factor's formula (spec FR-RISK-1..5).
 */
export class RiskEngineService {
  score(
    functionConfig: LambdaFunctionConfig,
    dependencies: DependencyRecord[],
    metrics: FunctionMetricsSummary,
    dependencyHealth: DependencyHealthSnapshot[],
    resilience: ResilienceAssessment,
    model: RiskScoringModel = RISK_SCORING_MODEL_V1,
  ): RiskScoreResult {
    const outboundDeps = dedupeByTargetId(dependencies.filter((d) => d.direction === 'OUTBOUND_CALL'));

    const factorBreakdown: RiskFactor[] = [
      this.scoreErrorRate(metrics, model),
      this.scoreThrottleRate(metrics, model),
      this.scoreDependencyCount(outboundDeps, model),
      this.scoreSynchronousDependencyRatio(outboundDeps, model),
      this.scoreDependencyHealth(dependencyHealth, model),
      this.scoreMissingDlq(resilience, model),
      this.scoreMissingRetryConfig(resilience, model),
      this.scoreTimeoutHygiene(functionConfig, model),
      this.scoreDurationTimeoutRatio(metrics, functionConfig.timeoutSeconds, model),
      this.scoreDirectServiceCoupling(outboundDeps, model),
      this.scoreHighFanOut(outboundDeps, model),
      this.scoreSinglePointOfFailure(outboundDeps, model),
    ];

    const rawScore = factorBreakdown.reduce((sum, factor) => sum + factor.weightedContribution, 0);
    const overallRiskScore = Math.max(0, Math.min(100, Math.round(rawScore)));

    return {
      functionArn: functionConfig.functionArn,
      overallRiskScore,
      riskLevel: classifyRiskTier(overallRiskScore, model.tierThresholds),
      scoringModelVersion: model.version,
      factorBreakdown,
      resilienceMechanisms: resilience,
    };
  }

  private factor(
    factor: RiskFactor['factor'],
    rawValue: RiskFactor['rawValue'],
    weightedContribution: number,
    maxContribution: number,
    explanation: string,
  ): RiskFactor {
    return { factor, rawValue, weightedContribution: round2(weightedContribution), maxContribution, explanation };
  }

  private scoreErrorRate(metrics: FunctionMetricsSummary, model: RiskScoringModel): RiskFactor {
    const cfg = model.weights.errorRate;
    if (metrics.status === 'UNAVAILABLE') {
      return this.factor(
        'ERROR_RATE',
        'unavailable',
        0,
        cfg.maxContribution,
        'CloudWatch metrics could not be fetched for this function, so error rate could not be evaluated.',
      );
    }
    if (!metrics.hasInvocations || metrics.errorRatePercent === null) {
      return this.factor(
        'ERROR_RATE',
        0,
        0,
        cfg.maxContribution,
        'No invocations were recorded in the metrics window, so error rate is not applicable.',
      );
    }
    const rate = metrics.errorRatePercent;
    const contribution = Math.min(cfg.maxContribution, rate * (cfg.maxContribution / cfg.saturationPercent));
    return this.factor(
      'ERROR_RATE',
      round2(rate),
      contribution,
      cfg.maxContribution,
      `Error rate is ${round2(rate)}% (this factor saturates at ${cfg.saturationPercent}%).`,
    );
  }

  private scoreThrottleRate(metrics: FunctionMetricsSummary, model: RiskScoringModel): RiskFactor {
    const cfg = model.weights.throttleRate;
    if (metrics.status === 'UNAVAILABLE') {
      return this.factor(
        'THROTTLE_RATE',
        'unavailable',
        0,
        cfg.maxContribution,
        'CloudWatch metrics could not be fetched for this function, so throttle rate could not be evaluated.',
      );
    }
    if (!metrics.hasInvocations || metrics.throttleRatePercent === null) {
      return this.factor(
        'THROTTLE_RATE',
        0,
        0,
        cfg.maxContribution,
        'No invocations were recorded in the metrics window, so throttle rate is not applicable.',
      );
    }
    const rate = metrics.throttleRatePercent;
    const contribution = Math.min(cfg.maxContribution, rate * (cfg.maxContribution / cfg.saturationPercent));
    return this.factor(
      'THROTTLE_RATE',
      round2(rate),
      contribution,
      cfg.maxContribution,
      `Throttle rate is ${round2(rate)}% (this factor saturates at ${cfg.saturationPercent}%).`,
    );
  }

  private scoreDependencyCount(outboundDeps: DependencyRecord[], model: RiskScoringModel): RiskFactor {
    const cfg = model.weights.dependencyCount;
    const count = outboundDeps.length;
    const contribution = Math.min(cfg.maxContribution, count * cfg.pointsPerDependency);
    return this.factor(
      'DEPENDENCY_COUNT',
      count,
      contribution,
      cfg.maxContribution,
      `Function has ${count} unique outbound ${count === 1 ? 'dependency' : 'dependencies'}.`,
    );
  }

  private scoreSynchronousDependencyRatio(outboundDeps: DependencyRecord[], model: RiskScoringModel): RiskFactor {
    const cfg = model.weights.synchronousDependencyRatio;
    if (outboundDeps.length === 0) {
      return this.factor(
        'SYNCHRONOUS_DEPENDENCY_RATIO',
        0,
        0,
        cfg.maxContribution,
        'No outbound dependencies were discovered.',
      );
    }
    const syncCount = outboundDeps.filter((d) => SYNCHRONOUS_TARGET_TYPES.has(d.targetType)).length;
    const ratio = syncCount / outboundDeps.length;
    const contribution = ratio * cfg.maxContribution;
    return this.factor(
      'SYNCHRONOUS_DEPENDENCY_RATIO',
      round2(ratio),
      contribution,
      cfg.maxContribution,
      `${syncCount} of ${outboundDeps.length} outbound dependencies (${round2(ratio * 100)}%) are classified synchronous.`,
    );
  }

  private scoreDependencyHealth(healthSnapshots: DependencyHealthSnapshot[], model: RiskScoringModel): RiskFactor {
    const cfg = model.weights.dependencyHealth;
    const unhealthyCount = healthSnapshots.filter((snapshot) =>
      snapshot.metrics.some((metric) => {
        const threshold = cfg.unhealthyThresholds[metric.name];
        return metric.status === 'OK' && metric.value !== null && threshold !== undefined && metric.value >= threshold;
      }),
    ).length;
    const contribution = Math.min(cfg.maxContribution, unhealthyCount * cfg.pointsPerUnhealthyDependency);
    return this.factor(
      'DEPENDENCY_HEALTH',
      unhealthyCount,
      contribution,
      cfg.maxContribution,
      unhealthyCount === 0
        ? 'No dependency health signals met or exceeded their unhealthy thresholds.'
        : `${unhealthyCount} ${unhealthyCount === 1 ? 'dependency shows' : 'dependencies show'} unhealthy CloudWatch signals.`,
    );
  }

  private scoreMissingDlq(resilience: ResilienceAssessment, model: RiskScoringModel): RiskFactor {
    const cfg = model.weights.missingDlq;
    const isFailureCaptureControl = (category: string): boolean =>
      category === 'LAMBDA_DLQ' || category === 'LAMBDA_DESTINATION_ON_FAILURE';

    const applicable = [...resilience.implementedControls, ...resilience.missingControls].some((c) =>
      isFailureCaptureControl(c.category),
    );
    if (!applicable) {
      return this.factor(
        'MISSING_DLQ',
        'not applicable',
        0,
        cfg.maxContribution,
        "Failure-capture controls (DLQ, on-failure destination) aren't applicable to this function's invocation pattern — see resilienceMechanisms.",
      );
    }

    const hasFailureCapture = resilience.implementedControls.some((c) => isFailureCaptureControl(c.category));
    return this.factor(
      'MISSING_DLQ',
      hasFailureCapture,
      hasFailureCapture ? 0 : cfg.maxContribution,
      cfg.maxContribution,
      hasFailureCapture
        ? 'A dead-letter queue or failure destination is configured.'
        : 'No dead-letter queue or failure destination is configured for a function with asynchronous or unknown invocation sources.',
    );
  }

  private scoreMissingRetryConfig(resilience: ResilienceAssessment, model: RiskScoringModel): RiskFactor {
    const cfg = model.weights.missingRetryConfig;
    const isEsmRetryControl = (category: string): boolean => category === 'EVENT_SOURCE_MAPPING_RETRY_CONFIG';

    const applicable = [...resilience.implementedControls, ...resilience.missingControls].some((c) =>
      isEsmRetryControl(c.category),
    );
    if (!applicable) {
      return this.factor(
        'MISSING_RETRY_CONFIG',
        'not applicable',
        0,
        cfg.maxContribution,
        'Function has no event source mapping triggers with retry configuration data available.',
      );
    }

    const hasNoRetry = resilience.missingControls.some((c) => isEsmRetryControl(c.category));
    return this.factor(
      'MISSING_RETRY_CONFIG',
      hasNoRetry,
      hasNoRetry ? cfg.maxContribution : 0,
      cfg.maxContribution,
      hasNoRetry
        ? 'At least one event source mapping is configured with zero retry attempts.'
        : 'Event source mapping retry configuration looks reasonable.',
    );
  }

  private scoreTimeoutHygiene(functionConfig: LambdaFunctionConfig, model: RiskScoringModel): RiskFactor {
    const cfg = model.weights.timeoutHygiene;
    const timeout = functionConfig.timeoutSeconds;
    const maxContribution = Math.max(cfg.atPlatformMaxPenalty, cfg.atUnmodifiedDefaultPenalty);

    if (timeout >= cfg.platformMaxTimeoutSeconds) {
      return this.factor(
        'TIMEOUT_HYGIENE',
        timeout,
        cfg.atPlatformMaxPenalty,
        maxContribution,
        `Timeout is set to the platform maximum (${cfg.platformMaxTimeoutSeconds}s) — a stuck invocation ties up concurrency for the full duration.`,
      );
    }
    if (timeout <= cfg.defaultTimeoutSeconds) {
      return this.factor(
        'TIMEOUT_HYGIENE',
        timeout,
        cfg.atUnmodifiedDefaultPenalty,
        maxContribution,
        `Timeout is at or below the unmodified AWS default (${cfg.defaultTimeoutSeconds}s), suggesting it was never tuned.`,
      );
    }
    return this.factor(
      'TIMEOUT_HYGIENE',
      timeout,
      0,
      maxContribution,
      `Timeout (${timeout}s) is neither at the platform maximum nor the unmodified default.`,
    );
  }

  private scoreDurationTimeoutRatio(
    metrics: FunctionMetricsSummary,
    timeoutSeconds: number,
    model: RiskScoringModel,
  ): RiskFactor {
    const cfg = model.weights.durationTimeoutRatio;
    const durationMs = metrics.durationP95Ms ?? metrics.durationAvgMs;

    if (metrics.status === 'UNAVAILABLE' || !metrics.hasInvocations || durationMs === null) {
      return this.factor(
        'DURATION_TIMEOUT_RATIO',
        'unavailable',
        0,
        cfg.maxContribution,
        'No duration data is available for this function in the metrics window.',
      );
    }

    const ratio = durationMs / (timeoutSeconds * 1000);
    const span = cfg.rampEndRatio - cfg.rampStartRatio;
    const contribution = Math.min(cfg.maxContribution, Math.max(0, ratio - cfg.rampStartRatio) * (cfg.maxContribution / span));
    return this.factor(
      'DURATION_TIMEOUT_RATIO',
      round2(ratio),
      contribution,
      cfg.maxContribution,
      `Duration is ${round2(ratio * 100)}% of the configured timeout.`,
    );
  }

  private scoreDirectServiceCoupling(outboundDeps: DependencyRecord[], model: RiskScoringModel): RiskFactor {
    const cfg = model.weights.directServiceCoupling;
    const matches = outboundDeps.filter((d) => cfg.targetTypes.includes(d.targetType));
    const contribution = Math.min(cfg.maxContribution, matches.length * cfg.pointsPerDependency);
    return this.factor(
      'DIRECT_SERVICE_COUPLING',
      matches.length,
      contribution,
      cfg.maxContribution,
      `${matches.length} outbound ${matches.length === 1 ? 'dependency directly couples' : 'dependencies directly couple'} to a data-plane/secret-store service (${cfg.targetTypes.join(', ')}).`,
    );
  }

  private scoreHighFanOut(outboundDeps: DependencyRecord[], model: RiskScoringModel): RiskFactor {
    const cfg = model.weights.highFanOut;
    const count = outboundDeps.length;
    const tier = cfg.tiers.find((t) => count >= t.minDependencyCount) ?? cfg.tiers[cfg.tiers.length - 1];
    const maxContribution = Math.max(...cfg.tiers.map((t) => t.contribution));
    return this.factor(
      'HIGH_FAN_OUT',
      count,
      tier.contribution,
      maxContribution,
      tier.contribution === 0
        ? `${count} outbound dependencies is within the normal range (no high fan-out penalty).`
        : `${count} outbound dependencies triggers the high fan-out tier (>= ${tier.minDependencyCount} dependencies).`,
    );
  }

  private scoreSinglePointOfFailure(outboundDeps: DependencyRecord[], model: RiskScoringModel): RiskFactor {
    const cfg = model.weights.singlePointOfFailure;
    const lambdaToLambdaSync = outboundDeps.some((d) => d.targetType === 'LAMBDA');
    const soleSyncDependency = outboundDeps.length === 1 && SYNCHRONOUS_TARGET_TYPES.has(outboundDeps[0].targetType);
    const isSpof = lambdaToLambdaSync || soleSyncDependency;

    const explanation = lambdaToLambdaSync
      ? 'Function synchronously invokes another Lambda function — a chained-invocation single point of failure.'
      : soleSyncDependency
        ? "Function has exactly one synchronous dependency with no redundancy — its failure is the function's failure."
        : 'No single-point-of-failure pattern detected.';

    return this.factor('SINGLE_POINT_OF_FAILURE', isSpof, isSpof ? cfg.maxContribution : 0, cfg.maxContribution, explanation);
  }
}
