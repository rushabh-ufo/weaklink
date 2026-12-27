import { CloudWatchClient, GetMetricDataCommand } from '@aws-sdk/client-cloudwatch';
import { DependencyHealthService, DependencyIdentity } from '../../../src/services/dependency-health.service';

function mockCloudWatchClient(region: string, sendImpl: (command: unknown) => unknown) {
  const client = new CloudWatchClient({ region });
  jest.spyOn(client, 'send').mockImplementation(sendImpl as never);
  return client;
}

function resultsFor(values: Record<string, number | undefined>) {
  return {
    MetricDataResults: Object.entries(values)
      .filter(([, value]) => value !== undefined)
      .map(([id, value]) => ({ Id: id, Values: [value as number], StatusCode: 'Complete' })),
  };
}

const SQS_QUEUE: DependencyIdentity = {
  targetType: 'SQS',
  targetId: 'arn:aws:sqs:us-east-1:123456789012:my-queue',
};
const DYNAMODB_TABLE: DependencyIdentity = {
  targetType: 'DYNAMODB',
  targetId: 'arn:aws:dynamodb:us-east-1:123456789012:table/Orders',
};

describe('DependencyHealthService', () => {
  describe('coverage ("where meaningful")', () => {
    it('omits a dependency of a target type with no defined health spec', async () => {
      const client = mockCloudWatchClient('us-east-1', () => Promise.resolve(resultsFor({})));
      const service = new DependencyHealthService(client);

      const results = await service.getHealthSnapshots([
        { targetType: 'S3', targetId: 'arn:aws:s3:::my-bucket' },
      ]);

      expect(results.size).toBe(0);
      expect(client.send).not.toHaveBeenCalled();
    });
  });

  describe('happy path', () => {
    it('fetches SQS queue health metrics with the correct namespace and dimension', async () => {
      const client = mockCloudWatchClient('us-east-1', () =>
        Promise.resolve(
          resultsFor({
            d0_0: 42, // ApproximateNumberOfMessagesVisible
            d0_1: 300, // ApproximateAgeOfOldestMessage
          }),
        ),
      );
      const service = new DependencyHealthService(client);

      const results = await service.getHealthSnapshots([SQS_QUEUE]);
      const snapshot = results.get(SQS_QUEUE.targetId);

      expect(snapshot?.namespace).toBe('AWS/SQS');
      expect(snapshot?.metrics).toEqual([
        { name: 'ApproximateNumberOfMessagesVisible', stat: 'Maximum', value: 42, status: 'OK' },
        { name: 'ApproximateAgeOfOldestMessage', stat: 'Maximum', value: 300, status: 'OK' },
      ]);

      const command = (client.send as jest.Mock).mock.calls[0][0] as GetMetricDataCommand;
      const query = command.input.MetricDataQueries?.[0];
      expect(query?.MetricStat?.Metric?.Namespace).toBe('AWS/SQS');
      expect(query?.MetricStat?.Metric?.Dimensions).toEqual([{ Name: 'QueueName', Value: 'my-queue' }]);
    });

    it('batches multiple dependencies of different types into one GetMetricData call', async () => {
      const client = mockCloudWatchClient('us-east-1', () =>
        Promise.resolve(
          resultsFor({
            d0_0: 1,
            d0_1: 2,
            d1_0: 0,
            d1_1: 0,
          }),
        ),
      );
      const service = new DependencyHealthService(client);

      const results = await service.getHealthSnapshots([SQS_QUEUE, DYNAMODB_TABLE]);

      expect(client.send).toHaveBeenCalledTimes(1);
      const command = (client.send as jest.Mock).mock.calls[0][0] as GetMetricDataCommand;
      expect(command.input.MetricDataQueries).toHaveLength(4); // 2 metrics each
      expect(results.size).toBe(2);
    });
  });

  describe('Sum vs. non-Sum missing-datapoint handling', () => {
    it('treats a missing Sum-stat datapoint as a legitimate zero', async () => {
      const client = mockCloudWatchClient('us-east-1', () => Promise.resolve(resultsFor({})));
      const service = new DependencyHealthService(client);

      const results = await service.getHealthSnapshots([DYNAMODB_TABLE]);
      const snapshot = results.get(DYNAMODB_TABLE.targetId);

      expect(snapshot?.metrics).toEqual([
        { name: 'ThrottledRequests', stat: 'Sum', value: 0, status: 'OK' },
        { name: 'SystemErrors', stat: 'Sum', value: 0, status: 'OK' },
      ]);
    });

    it('marks a missing Maximum/Average-stat datapoint explicitly unavailable, not zero', async () => {
      const client = mockCloudWatchClient('us-east-1', () => Promise.resolve(resultsFor({})));
      const service = new DependencyHealthService(client);

      const results = await service.getHealthSnapshots([SQS_QUEUE]);
      const snapshot = results.get(SQS_QUEUE.targetId);

      expect(snapshot?.metrics).toEqual([
        {
          name: 'ApproximateNumberOfMessagesVisible',
          stat: 'Maximum',
          value: null,
          status: 'UNAVAILABLE',
          reason: expect.any(String),
        },
        {
          name: 'ApproximateAgeOfOldestMessage',
          stat: 'Maximum',
          value: null,
          status: 'UNAVAILABLE',
          reason: expect.any(String),
        },
      ]);
    });
  });

  describe('unresolvable ARNs', () => {
    it('marks all metrics unavailable, without calling CloudWatch, for a wildcarded synthetic ARN', async () => {
      const client = mockCloudWatchClient('us-east-1', () => Promise.resolve(resultsFor({})));
      const service = new DependencyHealthService(client);

      const results = await service.getHealthSnapshots([
        { targetType: 'DYNAMODB', targetId: 'arn:aws:dynamodb:*:*:table/Orders' },
      ]);

      expect(client.send).not.toHaveBeenCalled();
      const snapshot = results.get('arn:aws:dynamodb:*:*:table/Orders');
      expect(snapshot?.metrics.every((m) => m.status === 'UNAVAILABLE')).toBe(true);
      expect(snapshot?.metrics[0].reason).toMatch(/wildcarded|information/i);
    });
  });

  describe('failure isolation', () => {
    it('marks a whole batch unavailable (not zero) when GetMetricData throws, without throwing itself', async () => {
      const client = mockCloudWatchClient('us-east-1', () => Promise.reject(new Error('AccessDenied')));
      const service = new DependencyHealthService(client);

      const results = await service.getHealthSnapshots([SQS_QUEUE, DYNAMODB_TABLE]);

      for (const snapshot of results.values()) {
        expect(snapshot.metrics.every((m) => m.status === 'UNAVAILABLE')).toBe(true);
        expect(snapshot.metrics[0].reason).toContain('AccessDenied');
      }
    });

    it('does not let a failure in one region affect a dependency in a different region', async () => {
      const defaultClient = mockCloudWatchClient('us-east-1', () => Promise.reject(new Error('Throttled')));
      const euClient = mockCloudWatchClient('eu-west-1', () => Promise.resolve(resultsFor({ d0_0: 1, d0_1: 1 })));
      const createClientForRegion = jest.fn().mockReturnValue(euClient);

      const service = new DependencyHealthService(defaultClient, createClientForRegion);
      const euDependency: DependencyIdentity = {
        targetType: 'SQS',
        targetId: 'arn:aws:sqs:eu-west-1:123456789012:eu-queue',
      };

      const results = await service.getHealthSnapshots([SQS_QUEUE, euDependency]);

      expect(createClientForRegion).toHaveBeenCalledWith('eu-west-1');
      expect(results.get(SQS_QUEUE.targetId)?.metrics.every((m) => m.status === 'UNAVAILABLE')).toBe(true);
      expect(results.get(euDependency.targetId)?.metrics.every((m) => m.status === 'OK')).toBe(true);
    });
  });

  describe('cross-region dependencies', () => {
    it('queries a dependency in a different region using a separate, factory-constructed client', async () => {
      const defaultClient = mockCloudWatchClient('us-east-1', () => Promise.resolve(resultsFor({})));
      const euClient = mockCloudWatchClient('eu-west-1', () => Promise.resolve(resultsFor({ d0_0: 7, d0_1: 12 })));
      const createClientForRegion = jest.fn().mockReturnValue(euClient);

      const service = new DependencyHealthService(defaultClient, createClientForRegion);
      const euDependency: DependencyIdentity = {
        targetType: 'SQS',
        targetId: 'arn:aws:sqs:eu-west-1:123456789012:eu-queue',
      };

      const results = await service.getHealthSnapshots([euDependency]);

      expect(createClientForRegion).toHaveBeenCalledWith('eu-west-1');
      expect(defaultClient.send).not.toHaveBeenCalled();
      expect(euClient.send).toHaveBeenCalledTimes(1);
      expect(results.get(euDependency.targetId)?.metrics[0]).toMatchObject({ value: 7, status: 'OK' });
    });

    it('reuses the same per-region client across multiple calls instead of constructing a new one each time', async () => {
      const defaultClient = mockCloudWatchClient('us-east-1', () => Promise.resolve(resultsFor({})));
      const euClient = mockCloudWatchClient('eu-west-1', () => Promise.resolve(resultsFor({})));
      const createClientForRegion = jest.fn().mockReturnValue(euClient);

      const service = new DependencyHealthService(defaultClient, createClientForRegion);
      const euDependencyA: DependencyIdentity = {
        targetType: 'SQS',
        targetId: 'arn:aws:sqs:eu-west-1:123456789012:queue-a',
      };
      const euDependencyB: DependencyIdentity = {
        targetType: 'SQS',
        targetId: 'arn:aws:sqs:eu-west-1:123456789012:queue-b',
      };

      await service.getHealthSnapshots([euDependencyA]);
      await service.getHealthSnapshots([euDependencyB]);

      expect(createClientForRegion).toHaveBeenCalledTimes(1);
    });
  });
});
