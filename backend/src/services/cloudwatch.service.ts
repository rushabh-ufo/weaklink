import {
  CloudWatchClient,
  GetMetricDataCommand,
  type MetricDataQuery,
  type MetricDataResult,
} from '@aws-sdk/client-cloudwatch';
import { logger } from '../utils/logger';
import { resolveMetricsWindow, type MetricsWindow, type MetricsWindowOptions } from '../utils/cloudwatch-metrics-window';
import type { FunctionIdentity, MetricsFetchStatus, FunctionMetricsSummary } from '../models/lambda-metrics.model';
import { targetEnvironmentCredentials } from '../utils/target-environment-credentials';

export type { MetricsWindowOptions };
/** Re-exported so existing `from '../services/cloudwatch.service'` imports keep working — the types themselves now live in `models/lambda-metrics.model.ts`. */
export type { FunctionIdentity, MetricsFetchStatus, FunctionMetricsSummary };

const NAMESPACE = 'AWS/Lambda';
/** GetMetricData allows up to 500 MetricDataQueries per call; each function costs QUERIES_PER_FUNCTION of them. */
const MAX_QUERIES_PER_REQUEST = 500;

type MetricKind = 'invocations' | 'errors' | 'throttles' | 'durationAvg' | 'durationP95' | 'concurrentMax';

/** One query per (function, metric+stat) pair — see spec: Invocations, Errors, Throttles, Duration (avg + p95), ConcurrentExecutions. */
const METRIC_QUERY_SPECS: Array<{ kind: MetricKind; metricName: string; stat: string }> = [
  { kind: 'invocations', metricName: 'Invocations', stat: 'Sum' },
  { kind: 'errors', metricName: 'Errors', stat: 'Sum' },
  { kind: 'throttles', metricName: 'Throttles', stat: 'Sum' },
  { kind: 'durationAvg', metricName: 'Duration', stat: 'Average' },
  { kind: 'durationP95', metricName: 'Duration', stat: 'p95' },
  { kind: 'concurrentMax', metricName: 'ConcurrentExecutions', stat: 'Maximum' },
];
const QUERIES_PER_FUNCTION = METRIC_QUERY_SPECS.length;
const MAX_FUNCTIONS_PER_REQUEST = Math.floor(MAX_QUERIES_PER_REQUEST / QUERIES_PER_FUNCTION);

/**
 * Fetches CloudWatch metrics for Lambda functions over a configurable time
 * window (default: the last 24 hours) — spec FR-MET-1..4.
 *
 * Batches aggressively to minimize API calls: every function's six metric
 * queries (Invocations/Errors/Throttles sums, Duration average + p95,
 * ConcurrentExecutions max) are packed into a single `GetMetricData` call
 * alongside as many other functions as fit under its 500-query limit
 * (currently ~83 functions per call), rather than one call per function per
 * metric. Each query's `Period` is set to span the *entire* requested window
 * in one bucket, so CloudWatch returns at most one datapoint per query — no
 * client-side aggregation across time buckets is needed.
 */
export class CloudWatchService {
  private readonly client: CloudWatchClient;

  /**
   * `region` selects which region's metrics this instance reads —
   * `AnalysisOrchestratorService` constructs one instance per configured
   * region (see docs/analysis-orchestration.md). Ignored when an explicit
   * `client` is supplied (its region is already fixed), which is how every
   * existing test that injects a mock client keeps working unchanged.
   */
  constructor(client?: CloudWatchClient, region?: string) {
    this.client = client ?? new CloudWatchClient({ region, credentials: targetEnvironmentCredentials() });
  }

  async getMetricsForFunctions(
    functions: FunctionIdentity[],
    options?: MetricsWindowOptions,
  ): Promise<Map<string, FunctionMetricsSummary>> {
    const window = resolveMetricsWindow(options);
    const output = new Map<string, FunctionMetricsSummary>();

    for (const batch of this.chunk(functions, MAX_FUNCTIONS_PER_REQUEST)) {
      await this.processBatch(batch, window, output);
    }

    return output;
  }

  async getFunctionMetrics(
    fn: FunctionIdentity,
    options?: MetricsWindowOptions,
  ): Promise<FunctionMetricsSummary> {
    const results = await this.getMetricsForFunctions([fn], options);
    const summary = results.get(fn.functionArn);
    if (!summary) {
      throw new Error(`No metrics summary was produced for ${fn.functionArn}`);
    }
    return summary;
  }

  private async processBatch(
    batch: FunctionIdentity[],
    window: MetricsWindow,
    output: Map<string, FunctionMetricsSummary>,
  ): Promise<void> {
    const { queries, idIndex } = this.buildQueries(batch, window.periodSeconds);

    let metricResults: MetricDataResult[];
    try {
      metricResults = await this.fetchMetricData(queries, window);
    } catch (error) {
      // One batch's failure (e.g. throttling, a permissions gap) never blocks the others,
      // and never fabricates zero-traffic-looking data for functions we simply couldn't ask about.
      const message = error instanceof Error ? error.message : String(error);
      logger.warn('GetMetricData failed for a batch of functions; marking them unavailable', {
        functionCount: batch.length,
        error: message,
      });
      for (const fn of batch) {
        output.set(fn.functionArn, this.unavailableSummary(fn, window, message));
      }
      return;
    }

    for (const summary of this.assembleResults(batch, idIndex, metricResults, window)) {
      output.set(summary.functionArn, summary);
    }
  }

  private chunk<T>(items: T[], size: number): T[][] {
    const chunks: T[][] = [];
    for (let i = 0; i < items.length; i += size) {
      chunks.push(items.slice(i, i + size));
    }
    return chunks;
  }

  private buildQueries(
    batch: FunctionIdentity[],
    periodSeconds: number,
  ): { queries: MetricDataQuery[]; idIndex: Map<string, { functionArn: string; kind: MetricKind }> } {
    const queries: MetricDataQuery[] = [];
    const idIndex = new Map<string, { functionArn: string; kind: MetricKind }>();

    batch.forEach((fn, index) => {
      for (const spec of METRIC_QUERY_SPECS) {
        const id = `f${index}_${spec.kind}`;
        idIndex.set(id, { functionArn: fn.functionArn, kind: spec.kind });
        queries.push({
          Id: id,
          MetricStat: {
            Metric: {
              Namespace: NAMESPACE,
              MetricName: spec.metricName,
              Dimensions: [{ Name: 'FunctionName', Value: fn.functionName }],
            },
            Period: periodSeconds,
            Stat: spec.stat,
          },
          ReturnData: true,
        });
      }
    });

    return { queries, idIndex };
  }

  private async fetchMetricData(
    queries: MetricDataQuery[],
    window: { startTime: Date; endTime: Date },
  ): Promise<MetricDataResult[]> {
    const results: MetricDataResult[] = [];
    let nextToken: string | undefined;

    do {
      const response = await this.client.send(
        new GetMetricDataCommand({
          MetricDataQueries: queries,
          StartTime: window.startTime,
          EndTime: window.endTime,
          NextToken: nextToken,
        }),
      );
      results.push(...(response.MetricDataResults ?? []));
      nextToken = response.NextToken;
    } while (nextToken);

    return results;
  }

  private assembleResults(
    batch: FunctionIdentity[],
    idIndex: Map<string, { functionArn: string; kind: MetricKind }>,
    metricResults: MetricDataResult[],
    window: { startTime: Date; endTime: Date },
  ): FunctionMetricsSummary[] {
    const values = new Map<string, Partial<Record<MetricKind, number>>>();
    for (const fn of batch) {
      values.set(fn.functionArn, {});
    }

    for (const result of metricResults) {
      const meta = result.Id ? idIndex.get(result.Id) : undefined;
      if (!meta) {
        continue;
      }
      const value = result.Values?.[0];
      if (value === undefined) {
        // "Where available": no datapoint (e.g. a percentile CloudWatch couldn't compute,
        // or simply no data in the window) — leave this metric unset rather than guessing.
        if (result.StatusCode && result.StatusCode !== 'Complete') {
          logger.info('CloudWatch returned no data for one metric query', {
            functionArn: meta.functionArn,
            metric: meta.kind,
            statusCode: result.StatusCode,
          });
        }
        continue;
      }
      const bucket = values.get(meta.functionArn);
      if (bucket) {
        bucket[meta.kind] = value;
      }
    }

    return batch.map((fn) => {
      const bucket = values.get(fn.functionArn) ?? {};
      const invocations = bucket.invocations ?? 0;
      const errors = bucket.errors ?? 0;
      const throttles = bucket.throttles ?? 0;
      const hasInvocations = invocations > 0;

      return {
        functionArn: fn.functionArn,
        functionName: fn.functionName,
        windowStart: window.startTime.toISOString(),
        windowEnd: window.endTime.toISOString(),
        status: 'OK',
        hasInvocations,
        invocations,
        errors,
        throttles,
        errorRatePercent: hasInvocations ? (errors / invocations) * 100 : null,
        throttleRatePercent: hasInvocations ? (throttles / invocations) * 100 : null,
        durationAvgMs: bucket.durationAvg ?? null,
        durationP95Ms: bucket.durationP95 ?? null,
        concurrentExecutionsMax: bucket.concurrentMax ?? 0,
      };
    });
  }

  private unavailableSummary(
    fn: FunctionIdentity,
    window: { startTime: Date; endTime: Date },
    errorReason: string,
  ): FunctionMetricsSummary {
    return {
      functionArn: fn.functionArn,
      functionName: fn.functionName,
      windowStart: window.startTime.toISOString(),
      windowEnd: window.endTime.toISOString(),
      status: 'UNAVAILABLE',
      hasInvocations: false,
      invocations: 0,
      errors: 0,
      throttles: 0,
      errorRatePercent: null,
      throttleRatePercent: null,
      durationAvgMs: null,
      durationP95Ms: null,
      concurrentExecutionsMax: 0,
      errorReason,
    };
  }
}
