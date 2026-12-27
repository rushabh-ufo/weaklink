export interface FunctionIdentity {
  functionArn: string;
  /** The CloudWatch `FunctionName` dimension takes the plain name, not the ARN. */
  functionName: string;
}

export type MetricsFetchStatus = 'OK' | 'UNAVAILABLE';

/**
 * A function's own CloudWatch metrics summary over one lookback window
 * (spec FR-MET-1..4) — produced by `CloudWatchService`, and persisted
 * verbatim as part of that function's `FunctionAnalysisResult` (see
 * `analysis.model.ts`) so a stored analysis captures the exact metrics
 * snapshot the risk score was computed from.
 */
export interface FunctionMetricsSummary {
  functionArn: string;
  functionName: string;
  windowStart: string;
  windowEnd: string;
  /** 'UNAVAILABLE' means the CloudWatch call itself failed — distinct from a genuine zero-traffic function, which is 'OK'. */
  status: MetricsFetchStatus;
  /** False for a genuinely idle function in this window — errorRate/throttleRate are then not applicable (null), not a healthy 0%. */
  hasInvocations: boolean;
  invocations: number;
  errors: number;
  throttles: number;
  /** errors / invocations * 100 — null when there were no invocations to divide by. */
  errorRatePercent: number | null;
  /** throttles / invocations * 100 — null when there were no invocations to divide by. */
  throttleRatePercent: number | null;
  durationAvgMs: number | null;
  /** Null when there was no Duration data, or when CloudWatch could not compute a percentile for this metric/period ("where available"). */
  durationP95Ms: number | null;
  concurrentExecutionsMax: number;
  errorReason?: string;
}
