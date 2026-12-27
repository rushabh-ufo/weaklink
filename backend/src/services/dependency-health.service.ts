import { CloudWatchClient, GetMetricDataCommand, type MetricDataQuery, type MetricDataResult } from '@aws-sdk/client-cloudwatch';
import { DependencyTargetType } from '../models/dependency.model';
import { DependencyHealthMetric, DependencyHealthSnapshot } from '../models/dependency-health.model';
import { resolveMetricsWindow, type MetricsWindow, type MetricsWindowOptions } from '../utils/cloudwatch-metrics-window';
import { DependencyHealthTypeSpec, findHealthSpec } from './dependency-health/health-metric-spec';
import { logger } from '../utils/logger';
import { targetEnvironmentCredentials } from '../utils/target-environment-credentials';

export type { MetricsWindowOptions };

const MAX_QUERIES_PER_REQUEST = 500;

export interface DependencyIdentity {
  targetType: DependencyTargetType;
  targetId: string;
}

interface ResolvedDependency {
  dependency: DependencyIdentity;
  spec: DependencyHealthTypeSpec;
  region: string;
  dimensions: Array<{ name: string; value: string }>;
}

/**
 * Enriches discovered dependencies with health signals from their own
 * CloudWatch namespace — a distinct concern from `CloudWatchService`, which
 * covers the *analyzed function's own* metrics. Implemented "where
 * meaningful" (see `dependency-health/health-metric-spec.ts`): SQS,
 * DynamoDB, API Gateway, Lambda (a dependency function), and Step
 * Functions. A dependency of a type with no defined health spec (S3, SNS,
 * EventBridge, Kinesis, Secrets Manager, SSM Parameter, etc.) is silently
 * omitted from the result — "no entry" means "not covered", not "checked
 * and empty".
 *
 * Never fails the whole analysis over one dependency's metrics: a spec that
 * exists but whose ARN can't be resolved to concrete dimensions (e.g. a
 * wildcarded synthetic ARN from a low-confidence, code-derived reference),
 * and a CloudWatch call that fails outright (throttling, permissions), both
 * produce an explicit `status: 'UNAVAILABLE'` per metric with a `reason` —
 * never an exception, and never a silently-dropped dependency.
 */
export class DependencyHealthService {
  private readonly clientsByRegion = new Map<string, CloudWatchClient>();
  private defaultRegion: string | undefined;

  constructor(
    private readonly defaultClient: CloudWatchClient = new CloudWatchClient({ credentials: targetEnvironmentCredentials() }),
    /** Injectable for tests; defaults to constructing a real per-region CloudWatchClient. */
    private readonly createClientForRegion: (region: string) => CloudWatchClient = (region) =>
      new CloudWatchClient({ region, credentials: targetEnvironmentCredentials() }),
  ) {}

  async getHealthSnapshots(
    dependencies: DependencyIdentity[],
    options?: MetricsWindowOptions,
  ): Promise<Map<string, DependencyHealthSnapshot>> {
    const window = resolveMetricsWindow(options);
    const output = new Map<string, DependencyHealthSnapshot>();

    const byRegion = new Map<string, ResolvedDependency[]>();
    for (const dependency of dependencies) {
      const spec = findHealthSpec(dependency.targetType);
      if (!spec) {
        continue; // "where meaningful" — this target type has no defined health signals
      }

      const region = spec.resolveRegion(dependency.targetId);
      const dimensions = spec.resolveDimensions(dependency.targetId);
      if (!region || !dimensions) {
        output.set(
          dependency.targetId,
          this.unresolvableSnapshot(dependency, spec, window, 'ARN does not contain enough information (e.g. a wildcarded region/account) to query CloudWatch'),
        );
        continue;
      }

      const list = byRegion.get(region) ?? [];
      list.push({ dependency, spec, region, dimensions });
      byRegion.set(region, list);
    }

    for (const [region, resolved] of byRegion) {
      const client = await this.getClientForRegion(region);
      for (const batch of this.chunkByQueryBudget(resolved)) {
        await this.processBatch(client, batch, window, output);
      }
    }

    return output;
  }

  /**
   * `CloudWatchClient.config.region` is an async provider, not a plain
   * string, so the default client's actual region is resolved once (no
   * network call — just the SDK's local region-resolution chain) and
   * memoized, rather than compared to as if it were a string.
   */
  private async resolveDefaultRegion(): Promise<string> {
    if (this.defaultRegion === undefined) {
      this.defaultRegion = await this.defaultClient.config.region();
    }
    return this.defaultRegion;
  }

  private async getClientForRegion(region: string): Promise<CloudWatchClient> {
    if (region === (await this.resolveDefaultRegion())) {
      return this.defaultClient;
    }
    let client = this.clientsByRegion.get(region);
    if (!client) {
      client = this.createClientForRegion(region);
      this.clientsByRegion.set(region, client);
    }
    return client;
  }

  private chunkByQueryBudget(items: ResolvedDependency[]): ResolvedDependency[][] {
    const batches: ResolvedDependency[][] = [];
    let current: ResolvedDependency[] = [];
    let currentQueryCount = 0;

    for (const item of items) {
      const cost = item.spec.metrics.length;
      if (current.length > 0 && currentQueryCount + cost > MAX_QUERIES_PER_REQUEST) {
        batches.push(current);
        current = [];
        currentQueryCount = 0;
      }
      current.push(item);
      currentQueryCount += cost;
    }
    if (current.length > 0) {
      batches.push(current);
    }
    return batches;
  }

  private async processBatch(
    client: CloudWatchClient,
    batch: ResolvedDependency[],
    window: MetricsWindow,
    output: Map<string, DependencyHealthSnapshot>,
  ): Promise<void> {
    const { queries, idIndex } = this.buildQueries(batch, window.periodSeconds);

    let metricResults: MetricDataResult[];
    try {
      metricResults = await this.fetchMetricData(client, queries, window);
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      logger.warn('GetMetricData failed for a batch of dependency health queries; marking them unavailable', {
        dependencyCount: batch.length,
        error: message,
      });
      for (const item of batch) {
        output.set(item.dependency.targetId, this.unavailableSnapshot(item, window, message));
      }
      return;
    }

    const valuesByTarget = new Map<string, Map<string, number>>();
    for (const item of batch) {
      valuesByTarget.set(item.dependency.targetId, new Map());
    }
    for (const result of metricResults) {
      const meta = result.Id ? idIndex.get(result.Id) : undefined;
      if (!meta) {
        continue;
      }
      const value = result.Values?.[0];
      if (value !== undefined) {
        valuesByTarget.get(meta.targetId)?.set(meta.metricName, value);
      }
    }

    for (const item of batch) {
      const values = valuesByTarget.get(item.dependency.targetId) ?? new Map();
      output.set(item.dependency.targetId, {
        targetType: item.dependency.targetType,
        targetId: item.dependency.targetId,
        namespace: item.spec.namespace,
        windowStart: window.startTime.toISOString(),
        windowEnd: window.endTime.toISOString(),
        metrics: item.spec.metrics.map((metric): DependencyHealthMetric => {
          const value = values.get(metric.name);
          if (value !== undefined) {
            return { name: metric.name, stat: metric.stat, value, status: 'OK' };
          }
          // A missing Sum datapoint legitimately means "zero occurrences" (same reasoning as
          // CloudWatchService's Invocations/Errors/Throttles). A missing Average/Maximum
          // datapoint has no safe zero interpretation — mark it explicitly unavailable instead.
          if (metric.stat === 'Sum') {
            return { name: metric.name, stat: metric.stat, value: 0, status: 'OK' };
          }
          return {
            name: metric.name,
            stat: metric.stat,
            value: null,
            status: 'UNAVAILABLE',
            reason: 'No CloudWatch data point was returned for this metric in the requested window',
          };
        }),
      });
    }
  }

  private buildQueries(
    batch: ResolvedDependency[],
    periodSeconds: number,
  ): { queries: MetricDataQuery[]; idIndex: Map<string, { targetId: string; metricName: string }> } {
    const queries: MetricDataQuery[] = [];
    const idIndex = new Map<string, { targetId: string; metricName: string }>();

    batch.forEach((item, depIndex) => {
      item.spec.metrics.forEach((metric, metricIndex) => {
        const id = `d${depIndex}_${metricIndex}`;
        idIndex.set(id, { targetId: item.dependency.targetId, metricName: metric.name });
        queries.push({
          Id: id,
          MetricStat: {
            Metric: {
              Namespace: item.spec.namespace,
              MetricName: metric.name,
              Dimensions: item.dimensions.map((d) => ({ Name: d.name, Value: d.value })),
            },
            Period: periodSeconds,
            Stat: metric.stat,
          },
          ReturnData: true,
        });
      });
    });

    return { queries, idIndex };
  }

  private async fetchMetricData(
    client: CloudWatchClient,
    queries: MetricDataQuery[],
    window: MetricsWindow,
  ): Promise<MetricDataResult[]> {
    const results: MetricDataResult[] = [];
    let nextToken: string | undefined;

    do {
      const response = await client.send(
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

  private unavailableSnapshot(
    item: ResolvedDependency,
    window: MetricsWindow,
    reason: string,
  ): DependencyHealthSnapshot {
    return {
      targetType: item.dependency.targetType,
      targetId: item.dependency.targetId,
      namespace: item.spec.namespace,
      windowStart: window.startTime.toISOString(),
      windowEnd: window.endTime.toISOString(),
      metrics: item.spec.metrics.map((metric) => ({
        name: metric.name,
        stat: metric.stat,
        value: null,
        status: 'UNAVAILABLE',
        reason,
      })),
    };
  }

  private unresolvableSnapshot(
    dependency: DependencyIdentity,
    spec: DependencyHealthTypeSpec,
    window: MetricsWindow,
    reason: string,
  ): DependencyHealthSnapshot {
    return {
      targetType: dependency.targetType,
      targetId: dependency.targetId,
      namespace: spec.namespace,
      windowStart: window.startTime.toISOString(),
      windowEnd: window.endTime.toISOString(),
      metrics: spec.metrics.map((metric) => ({
        name: metric.name,
        stat: metric.stat,
        value: null,
        status: 'UNAVAILABLE',
        reason,
      })),
    };
  }
}
