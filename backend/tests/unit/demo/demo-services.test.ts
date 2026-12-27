import {
  DemoCloudWatchService,
  DemoDependencyDiscoveryService,
  DemoDependencyHealthService,
  DemoLambdaDiscoveryService,
  DemoResilienceAnalyzerService,
} from '../../../src/demo/demo-services';
import { DEMO_FUNCTION_FIXTURES } from '../../../src/demo/demo-fixtures';

/**
 * Each Demo*Service just looks up the matching fixture and returns its
 * pre-canned data — these tests confirm that lookup actually returns what
 * demo-fixtures.ts defines, for every fixture, rather than re-testing the
 * fixtures' content itself (see demo-fixtures.test.ts for that).
 */
describe('demo services', () => {
  describe('DemoLambdaDiscoveryService', () => {
    it('returns every fixture config', async () => {
      const service = new DemoLambdaDiscoveryService();
      const result = await service.discoverFunctions();
      expect(result).toEqual(DEMO_FUNCTION_FIXTURES.map((f) => f.config));
    });
  });

  describe('DemoDependencyDiscoveryService', () => {
    it('returns the matching fixture dependencies for a known function', async () => {
      const service = new DemoDependencyDiscoveryService();
      const fixture = DEMO_FUNCTION_FIXTURES[0];
      const result = await service.resolveDependencies(fixture.config);
      expect(result).toEqual(fixture.dependencies);
    });

    it('returns an empty array for an unknown function ARN', async () => {
      const service = new DemoDependencyDiscoveryService();
      const result = await service.resolveDependencies({ ...DEMO_FUNCTION_FIXTURES[0].config, functionArn: 'arn:aws:lambda:us-east-1:123456789012:function:not-a-demo-function' });
      expect(result).toEqual([]);
    });
  });

  describe('DemoCloudWatchService', () => {
    it('returns the matching fixture metrics for a known function', async () => {
      const service = new DemoCloudWatchService();
      const fixture = DEMO_FUNCTION_FIXTURES[0];
      const result = await service.getFunctionMetrics({ functionArn: fixture.config.functionArn });
      expect(result).toEqual(fixture.metrics);
    });

    it('degrades to an UNAVAILABLE summary for an unknown function ARN', async () => {
      const service = new DemoCloudWatchService();
      const unknownArn = 'arn:aws:lambda:us-east-1:123456789012:function:not-a-demo-function';
      const result = await service.getFunctionMetrics({ functionArn: unknownArn });
      expect(result.status).toBe('UNAVAILABLE');
      expect(result.functionArn).toBe(unknownArn);
      expect(result.hasInvocations).toBe(false);
    });
  });

  describe('DemoDependencyHealthService', () => {
    it('returns only the health snapshots matching the requested dependencies', async () => {
      const service = new DemoDependencyHealthService();
      const fixtureWithHealth = DEMO_FUNCTION_FIXTURES.find((f) => f.dependencyHealth.length > 0)!;
      const snapshot = fixtureWithHealth.dependencyHealth[0];

      const result = await service.getHealthSnapshots([{ targetType: snapshot.targetType, targetId: snapshot.targetId }]);

      expect(result.size).toBe(1);
      expect(result.get(snapshot.targetId)).toEqual(snapshot);
    });

    it('omits entries for dependencies with no demo health snapshot', async () => {
      const service = new DemoDependencyHealthService();
      const result = await service.getHealthSnapshots([{ targetType: 'SNS', targetId: 'arn:aws:sns:us-east-1:123456789012:no-such-topic' }]);
      expect(result.size).toBe(0);
    });
  });

  describe('DemoResilienceAnalyzerService', () => {
    it('returns the matching fixture resilience assessment for a known function', async () => {
      const service = new DemoResilienceAnalyzerService();
      const fixture = DEMO_FUNCTION_FIXTURES[0];
      const result = await service.analyze(fixture.config);
      expect(result).toEqual(fixture.resilience);
    });

    it('returns an empty assessment for an unknown function', async () => {
      const service = new DemoResilienceAnalyzerService();
      const unknownConfig = { ...DEMO_FUNCTION_FIXTURES[0].config, functionArn: 'arn:aws:lambda:us-east-1:123456789012:function:not-a-demo-function' };
      const result = await service.analyze(unknownConfig);
      expect(result).toEqual({ functionArn: unknownConfig.functionArn, implementedControls: [], missingControls: [] });
    });
  });
});
