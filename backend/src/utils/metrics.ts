import { loadConfig } from '../config/application-config';

/**
 * CloudWatch custom metrics for the analyzer's own operational health — see
 * docs/observability.md for the full list, what each one means, and exactly
 * where it's emitted.
 *
 * Uses the CloudWatch Embedded Metric Format (EMF): each call writes ONE
 * structured JSON log line to stdout that is simultaneously a normal,
 * CloudWatch-Logs-Insights-queryable log entry *and* a metric CloudWatch
 * automatically extracts from the log stream — no `cloudwatch:PutMetricData`
 * IAM permission needed (the log line itself is the entire mechanism,
 * already covered by the standard Lambda logging permissions every function
 * in this stack has), and no extra API call or latency per metric.
 *
 * Deliberately NOT routed through `logger.ts`: `logger`'s level filtering
 * (`LOG_LEVEL`) is an operational verbosity knob for debug/info/warn/error
 * *messages* — metrics must never be silently dropped just because someone
 * turned log verbosity down for noise reasons, so this always writes,
 * regardless of `LOG_LEVEL`.
 */

const NAMESPACE = 'Weaklink';

export type MetricName =
  | 'AnalysisStarted'
  | 'AnalysisCompleted'
  | 'AnalysisFailed'
  | 'FunctionsAnalyzed'
  | 'DependenciesDiscovered'
  | 'AWSAPIErrors'
  | 'AIAnalysisFailures'
  | 'AnalysisDuration';

export type MetricUnit = 'Count' | 'Milliseconds';

export interface RecordMetricOptions {
  /**
   * Low-cardinality only — becomes a real CloudWatch metric dimension (e.g.
   * `Region`, `Source`). Never put an identifier like `analysisId`,
   * `functionArn`, or `accountId` here: CloudWatch indexes and bills by
   * *dimension combination*, so a high-cardinality value silently creates a
   * brand-new metric time series per distinct value — the opposite of what
   * a dimension is for. Those identifiers belong in `context` instead.
   * `Stage` (dev/staging/prod) is always added automatically.
   */
  dimensions?: Record<string, string>;
  /**
   * Extra fields included in the same log line so it's searchable in
   * CloudWatch Logs Insights (`analysisId`, `accountId`, `region`,
   * `functionArn`, ...) — logged, but never treated as a CloudWatch metric
   * dimension, however many distinct values it takes on.
   */
  context?: Record<string, unknown>;
}

/**
 * Records one data point for `name`. Safe to call at high frequency (once
 * per function, per region, etc.) — CloudWatch aggregates same-named
 * same-dimension data points into statistics (Sum/Average/...) over
 * whatever period a dashboard or alarm queries.
 */
export function recordMetric(name: MetricName, value: number, unit: MetricUnit, options?: RecordMetricOptions): void {
  const dimensions = { Stage: safeStage(), ...options?.dimensions };
  const dimensionKeys = Object.keys(dimensions);

  const entry = {
    level: 'INFO',
    message: name,
    timestamp: new Date().toISOString(),
    _aws: {
      Timestamp: Date.now(),
      CloudWatchMetrics: [
        {
          Namespace: NAMESPACE,
          Dimensions: [dimensionKeys],
          Metrics: [{ Name: name, Unit: unit }],
        },
      ],
    },
    [name]: value,
    ...dimensions,
    ...options?.context,
  };
  // eslint-disable-next-line no-console
  console.log(JSON.stringify(entry));
}

function safeStage(): string {
  try {
    return loadConfig().stage;
  } catch {
    return 'unknown';
  }
}
