import { CloudWatchClient, GetMetricDataCommand } from '@aws-sdk/client-cloudwatch';
import { CloudWatchService, FunctionIdentity } from '../../../src/services/cloudwatch.service';

function mockCloudWatchClient(sendImpl: (command: unknown) => unknown) {
  const client = new CloudWatchClient({ region: 'us-east-1' });
  jest.spyOn(client, 'send').mockImplementation(sendImpl as never);
  return client;
}

function fn(name: string, suffix = name): FunctionIdentity {
  return {
    functionArn: `arn:aws:lambda:us-east-1:123456789012:function:${suffix}`,
    functionName: name,
  };
}

/** Builds a fake GetMetricDataCommandOutput from a map of query id -> single value (or undefined for "no data"). */
function resultsFor(values: Record<string, number | undefined>) {
  return {
    MetricDataResults: Object.entries(values).map(([id, value]) => ({
      Id: id,
      Values: value === undefined ? [] : [value],
      StatusCode: value === undefined ? 'PartialData' : 'Complete',
    })),
  };
}

describe('CloudWatchService', () => {
  describe('batching', () => {
    it('issues a single GetMetricData call for a batch of functions, each with 6 queries', async () => {
      const client = mockCloudWatchClient(() =>
        Promise.resolve(
          resultsFor({
            f0_invocations: 100,
            f0_errors: 5,
            f0_throttles: 1,
            f0_durationAvg: 120,
            f0_durationP95: 300,
            f0_concurrentMax: 4,
            f1_invocations: 50,
            f1_errors: 0,
            f1_throttles: 0,
            f1_durationAvg: 80,
            f1_durationP95: 150,
            f1_concurrentMax: 2,
          }),
        ),
      );

      const service = new CloudWatchService(client);
      const results = await service.getMetricsForFunctions([fn('fn-a'), fn('fn-b')]);

      expect(client.send).toHaveBeenCalledTimes(1);
      const command = (client.send as jest.Mock).mock.calls[0][0] as GetMetricDataCommand;
      expect(command).toBeInstanceOf(GetMetricDataCommand);
      expect(command.input.MetricDataQueries).toHaveLength(12); // 2 functions * 6 metrics

      expect(results.get('arn:aws:lambda:us-east-1:123456789012:function:fn-a')).toMatchObject({
        invocations: 100,
        errors: 5,
        throttles: 1,
        errorRatePercent: 5,
        throttleRatePercent: 1,
        durationAvgMs: 120,
        durationP95Ms: 300,
        concurrentExecutionsMax: 4,
      });
      expect(results.get('arn:aws:lambda:us-east-1:123456789012:function:fn-b')).toMatchObject({
        invocations: 50,
        errorRatePercent: 0,
      });
    });

    it('splits more than 83 functions (500/6 queries) into multiple GetMetricData calls', async () => {
      const client = mockCloudWatchClient((command) => {
        const queries = (command as GetMetricDataCommand).input.MetricDataQueries ?? [];
        const values: Record<string, number> = {};
        for (const q of queries) {
          values[q.Id as string] = 1;
        }
        return Promise.resolve(resultsFor(values));
      });

      const functions = Array.from({ length: 100 }, (_, i) => fn(`fn-${i}`));
      const service = new CloudWatchService(client);
      const results = await service.getMetricsForFunctions(functions);

      expect(client.send).toHaveBeenCalledTimes(2); // 83 + 17
      expect(results.size).toBe(100);
    });

    it('sets a single Period spanning the whole requested window on every query', async () => {
      const client = mockCloudWatchClient(() => Promise.resolve(resultsFor({})));
      const service = new CloudWatchService(client);

      await service.getMetricsForFunctions([fn('fn-a')], { lookbackHours: 24 });

      const command = (client.send as jest.Mock).mock.calls[0][0] as GetMetricDataCommand;
      const periods = new Set(command.input.MetricDataQueries?.map((q) => q.MetricStat?.Period));
      expect(periods.size).toBe(1);
      expect([...periods][0]).toBe(24 * 60 * 60); // 24h window, rounded to a multiple of 60s
    });
  });

  describe('time window', () => {
    it('defaults to the last 24 hours when no options are given', async () => {
      const client = mockCloudWatchClient(() => Promise.resolve(resultsFor({})));
      const service = new CloudWatchService(client);

      const before = Date.now();
      await service.getMetricsForFunctions([fn('fn-a')]);

      const command = (client.send as jest.Mock).mock.calls[0][0] as GetMetricDataCommand;
      const start = command.input.StartTime as Date;
      const end = command.input.EndTime as Date;

      expect(end.getTime()).toBeGreaterThanOrEqual(before);
      expect(end.getTime() - start.getTime()).toBeCloseTo(24 * 60 * 60 * 1000, -3);
    });

    it('honors a configurable lookbackHours', async () => {
      const client = mockCloudWatchClient(() => Promise.resolve(resultsFor({})));
      const service = new CloudWatchService(client);

      await service.getMetricsForFunctions([fn('fn-a')], { lookbackHours: 1 });

      const command = (client.send as jest.Mock).mock.calls[0][0] as GetMetricDataCommand;
      const start = command.input.StartTime as Date;
      const end = command.input.EndTime as Date;
      expect(end.getTime() - start.getTime()).toBeCloseTo(60 * 60 * 1000, -3);
    });

    it('honors an explicit startTime/endTime override', async () => {
      const client = mockCloudWatchClient(() => Promise.resolve(resultsFor({})));
      const service = new CloudWatchService(client);
      const startTime = new Date('2026-01-01T00:00:00.000Z');
      const endTime = new Date('2026-01-02T00:00:00.000Z');

      await service.getMetricsForFunctions([fn('fn-a')], { startTime, endTime });

      const command = (client.send as jest.Mock).mock.calls[0][0] as GetMetricDataCommand;
      expect(command.input.StartTime).toEqual(startTime);
      expect(command.input.EndTime).toEqual(endTime);
    });
  });

  describe('zero-invocation handling', () => {
    it('reports hasInvocations=false and null rates/duration for a function with no invocations', async () => {
      const client = mockCloudWatchClient(() =>
        Promise.resolve(
          resultsFor({
            f0_invocations: undefined,
            f0_errors: undefined,
            f0_throttles: undefined,
            f0_durationAvg: undefined,
            f0_durationP95: undefined,
            f0_concurrentMax: undefined,
          }),
        ),
      );

      const service = new CloudWatchService(client);
      const [summary] = [...(await service.getMetricsForFunctions([fn('idle-fn')])).values()];

      expect(summary).toMatchObject({
        status: 'OK',
        hasInvocations: false,
        invocations: 0,
        errors: 0,
        throttles: 0,
        errorRatePercent: null,
        throttleRatePercent: null,
        durationAvgMs: null,
        durationP95Ms: null,
        concurrentExecutionsMax: 0,
      });
    });

    it('does not divide by zero when invocations is 0 but errors somehow has a value', async () => {
      // Defensive case: should never happen from real CloudWatch data, but the null-guard
      // must be based on invocations, not on whether errors/throttles happen to be present.
      const client = mockCloudWatchClient(() =>
        Promise.resolve(resultsFor({ f0_invocations: undefined, f0_errors: 3 })),
      );

      const service = new CloudWatchService(client);
      const [summary] = [...(await service.getMetricsForFunctions([fn('weird-fn')])).values()];

      expect(summary.invocations).toBe(0);
      expect(summary.errorRatePercent).toBeNull();
    });
  });

  describe('error rate / throttle rate math', () => {
    it('computes errorRate and throttleRate as percentages', async () => {
      const client = mockCloudWatchClient(() =>
        Promise.resolve(resultsFor({ f0_invocations: 200, f0_errors: 10, f0_throttles: 4 })),
      );

      const service = new CloudWatchService(client);
      const [summary] = [...(await service.getMetricsForFunctions([fn('busy-fn')])).values()];

      expect(summary.errorRatePercent).toBe(5);
      expect(summary.throttleRatePercent).toBe(2);
    });
  });

  describe('p95 duration "where available"', () => {
    it('returns null for durationP95Ms when CloudWatch could not compute it, without affecting other metrics', async () => {
      const client = mockCloudWatchClient(() =>
        Promise.resolve(
          resultsFor({
            f0_invocations: 50000,
            f0_errors: 0,
            f0_throttles: 0,
            f0_durationAvg: 200,
            f0_durationP95: undefined, // CloudWatch rejected the percentile for this high-volume period
            f0_concurrentMax: 20,
          }),
        ),
      );

      const service = new CloudWatchService(client);
      const [summary] = [...(await service.getMetricsForFunctions([fn('high-volume-fn')])).values()];

      expect(summary.durationP95Ms).toBeNull();
      expect(summary.durationAvgMs).toBe(200);
      expect(summary.invocations).toBe(50000);
    });
  });

  describe('failure isolation', () => {
    it('marks a batch as UNAVAILABLE (not zero-traffic) when GetMetricData throws, without throwing itself', async () => {
      const client = mockCloudWatchClient(() => Promise.reject(new Error('ThrottlingException')));

      const service = new CloudWatchService(client);
      const results = await service.getMetricsForFunctions([fn('fn-a'), fn('fn-b')]);

      for (const summary of results.values()) {
        expect(summary.status).toBe('UNAVAILABLE');
        expect(summary.hasInvocations).toBe(false);
        expect(summary.errorRatePercent).toBeNull();
        expect(summary.errorReason).toContain('ThrottlingException');
      }
    });

    it('lets one failed batch not affect a separately-processed successful batch', async () => {
      let call = 0;
      const client = mockCloudWatchClient(() => {
        call += 1;
        if (call === 1) {
          return Promise.reject(new Error('Throttled'));
        }
        return Promise.resolve(resultsFor({ f0_invocations: 10, f0_errors: 0 }));
      });

      const functions = Array.from({ length: 90 }, (_, i) => fn(`fn-${i}`)); // forces 2 batches (83 + 7)
      const service = new CloudWatchService(client);
      const results = await service.getMetricsForFunctions(functions);

      const statuses = new Set([...results.values()].map((r) => r.status));
      expect(statuses.has('UNAVAILABLE')).toBe(true);
      expect(statuses.has('OK')).toBe(true);
    });
  });

  describe('getFunctionMetrics (single-function convenience method)', () => {
    it('returns the summary for the one requested function', async () => {
      const client = mockCloudWatchClient(() =>
        Promise.resolve(resultsFor({ f0_invocations: 42 })),
      );

      const service = new CloudWatchService(client);
      const summary = await service.getFunctionMetrics(fn('solo-fn'));

      expect(summary.invocations).toBe(42);
      expect(summary.functionName).toBe('solo-fn');
    });
  });

  it('constructs its default client scoped to the given region, when no explicit client is supplied', async () => {
    const service = new CloudWatchService(undefined, 'ap-southeast-2');
    const client = (service as unknown as { client: CloudWatchClient }).client;

    await expect(client.config.region()).resolves.toBe('ap-southeast-2');
  });
});
