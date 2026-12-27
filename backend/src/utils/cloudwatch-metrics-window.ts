const DEFAULT_LOOKBACK_HOURS = 24;

export interface MetricsWindowOptions {
  /** Defaults to 24 hours. Ignored if `startTime`/`endTime` are both given. */
  lookbackHours?: number;
  startTime?: Date;
  endTime?: Date;
}

export interface MetricsWindow {
  startTime: Date;
  endTime: Date;
  periodSeconds: number;
}

/**
 * CloudWatch requires `Period` to be a multiple of a granularity that
 * depends on how far back `StartTime` is (60s within 15 days, 300s within
 * 63 days, 3600s beyond that) — otherwise no data points are returned at
 * all. We round the whole window's length up to the nearest multiple of
 * that granularity, so the entire window fits in exactly one bucket and
 * `GetMetricData` returns at most one datapoint per query.
 */
function resolvePeriodSeconds(startTime: Date, endTime: Date): number {
  const ageDays = (Date.now() - startTime.getTime()) / 86_400_000;
  const granularitySeconds = ageDays > 63 ? 3600 : ageDays > 15 ? 300 : 60;
  const windowSeconds = Math.max(1, Math.ceil((endTime.getTime() - startTime.getTime()) / 1000));
  return Math.ceil(windowSeconds / granularitySeconds) * granularitySeconds;
}

/** Resolves a caller-supplied time window (default: the last 24 hours) into concrete start/end times plus a CloudWatch-valid single-bucket Period. */
export function resolveMetricsWindow(options?: MetricsWindowOptions): MetricsWindow {
  const endTime = options?.endTime ?? new Date();
  const startTime =
    options?.startTime ??
    new Date(endTime.getTime() - (options?.lookbackHours ?? DEFAULT_LOOKBACK_HOURS) * 3_600_000);
  return { startTime, endTime, periodSeconds: resolvePeriodSeconds(startTime, endTime) };
}
