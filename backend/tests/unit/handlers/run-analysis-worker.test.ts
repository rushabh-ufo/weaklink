import type { AnalysisJob } from '../../../src/models/analysis.model';

const getAnalysisJob = jest.fn();
const putAnalysisJob = jest.fn();
jest.mock('../../../src/repositories/analysis.repository', () => ({
  AnalysisRepository: jest.fn().mockImplementation(() => ({ getAnalysisJob, putAnalysisJob })),
}));

const runAnalysis = jest.fn();
jest.mock('../../../src/services/analysis-orchestrator.service', () => ({
  AnalysisOrchestratorService: jest.fn().mockImplementation(() => ({ runAnalysis })),
}));

import { handler } from '../../../src/handlers/run-analysis-worker';

function job(overrides: Partial<AnalysisJob> = {}): AnalysisJob {
  return {
    analysisId: 'analysis-1',
    accountId: '123456789012',
    regions: ['us-east-1'],
    status: 'PENDING',
    totalFunctions: 0,
    completedCount: 0,
    failedCount: 0,
    createdAt: '2026-09-04T00:00:00.000Z',
    updatedAt: '2026-09-04T00:00:00.000Z',
    ...overrides,
  };
}

describe('run-analysis-worker handler', () => {
  beforeEach(() => {
    getAnalysisJob.mockReset();
    putAnalysisJob.mockReset().mockResolvedValue(undefined);
    runAnalysis.mockReset();
  });

  it('loads the job and runs the orchestrator', async () => {
    const storedJob = job();
    getAnalysisJob.mockResolvedValue(storedJob);
    runAnalysis.mockResolvedValue({ ...storedJob, status: 'COMPLETED' });

    await handler({ analysisId: 'analysis-1', accountId: '123456789012' });

    expect(getAnalysisJob).toHaveBeenCalledWith('123456789012', 'analysis-1');
    expect(runAnalysis).toHaveBeenCalledWith(storedJob);
    expect(putAnalysisJob).not.toHaveBeenCalled();
  });

  it('logs and returns without running the orchestrator when the job cannot be found', async () => {
    getAnalysisJob.mockResolvedValue(undefined);

    await handler({ analysisId: 'missing', accountId: '123456789012' });

    expect(runAnalysis).not.toHaveBeenCalled();
  });

  it('marks the job FAILED when runAnalysis throws unexpectedly', async () => {
    const storedJob = job();
    getAnalysisJob.mockResolvedValue(storedJob);
    runAnalysis.mockRejectedValue(new Error('unexpected bug'));

    await handler({ analysisId: 'analysis-1', accountId: '123456789012' });

    expect(putAnalysisJob).toHaveBeenCalledWith(expect.objectContaining({ analysisId: 'analysis-1', status: 'FAILED' }));
  });

  it('does not throw when persisting the FAILED status itself fails', async () => {
    const storedJob = job();
    getAnalysisJob.mockResolvedValue(storedJob);
    runAnalysis.mockRejectedValue(new Error('unexpected bug'));
    putAnalysisJob.mockRejectedValue(new Error('DynamoDB unavailable'));

    await expect(handler({ analysisId: 'analysis-1', accountId: '123456789012' })).resolves.toBeUndefined();
  });

  describe('inspectable account check', () => {
    afterEach(() => {
      delete process.env.TARGET_ENVIRONMENT_ROLE_ARN;
    });

    it('fails a job for another account instead of scanning the inspection role\'s account under its label', async () => {
      process.env.TARGET_ENVIRONMENT_ROLE_ARN = 'arn:aws:iam::111122223333:role/weaklink-inspection-dev';
      getAnalysisJob.mockResolvedValue(job({ accountId: '999988887777' }));

      await handler({ analysisId: 'analysis-1', accountId: '999988887777' });

      expect(runAnalysis).not.toHaveBeenCalled();
      expect(putAnalysisJob).toHaveBeenCalledWith(expect.objectContaining({ status: 'FAILED' }));
    });

    it('still runs a demo job labelled with another account', async () => {
      process.env.TARGET_ENVIRONMENT_ROLE_ARN = 'arn:aws:iam::111122223333:role/weaklink-inspection-dev';
      const demoJob = job({ options: { demo: true } });
      getAnalysisJob.mockResolvedValue(demoJob);
      runAnalysis.mockResolvedValue({ ...demoJob, status: 'COMPLETED' });

      await handler({ analysisId: 'analysis-1', accountId: '123456789012' });

      expect(runAnalysis).toHaveBeenCalledWith(demoJob);
    });
  });

  describe('demo mode', () => {
    it('constructs one real orchestrator (repository only) and one demo orchestrator (demo services) at module load', async () => {
      // clearMocks (jest.config.js) wipes mock.calls before this test even
      // starts, including the constructor calls the top-level static import
      // made when this file first loaded — so re-import fresh, after
      // resetModules, to observe those calls actually happening.
      jest.resetModules();
      await import('../../../src/handlers/run-analysis-worker');
      const { AnalysisOrchestratorService: FreshAnalysisOrchestratorService } = await import(
        '../../../src/services/analysis-orchestrator.service'
      );
      // resetModules gives every module (this test's demo-services included) a
      // fresh registry entry, so the classes must be re-imported here too —
      // the DemoLambdaDiscoveryService imported at file-top before the reset
      // is a *different* class identity and would fail `instanceof`.
      const {
        DemoCloudWatchService: FreshDemoCloudWatchService,
        DemoDependencyDiscoveryService: FreshDemoDependencyDiscoveryService,
        DemoDependencyHealthService: FreshDemoDependencyHealthService,
        DemoLambdaDiscoveryService: FreshDemoLambdaDiscoveryService,
        DemoResilienceAnalyzerService: FreshDemoResilienceAnalyzerService,
      } = await import('../../../src/demo/demo-services');

      const calls = (FreshAnalysisOrchestratorService as unknown as jest.Mock).mock.calls;

      expect(calls).toContainEqual([{ repository: expect.anything() }]);

      const demoCall = calls.find((call) => call[0]?.lambdaDiscovery instanceof FreshDemoLambdaDiscoveryService);
      expect(demoCall).toBeDefined();
      expect(demoCall![0]).toEqual(
        expect.objectContaining({
          lambdaDiscovery: expect.any(FreshDemoLambdaDiscoveryService),
          dependencyDiscovery: expect.any(FreshDemoDependencyDiscoveryService),
          cloudWatch: expect.any(FreshDemoCloudWatchService),
          dependencyHealth: expect.any(FreshDemoDependencyHealthService),
          resilienceAnalyzer: expect.any(FreshDemoResilienceAnalyzerService),
        }),
      );
    });

    it('runs a demo job (options.demo: true) through the orchestrator without error', async () => {
      const storedJob = job({ options: { demo: true } });
      getAnalysisJob.mockResolvedValue(storedJob);
      runAnalysis.mockResolvedValue({ ...storedJob, status: 'COMPLETED' });

      await handler({ analysisId: 'analysis-1', accountId: '123456789012' });

      expect(runAnalysis).toHaveBeenCalledWith(storedJob);
      expect(putAnalysisJob).not.toHaveBeenCalled();
    });
  });
});
