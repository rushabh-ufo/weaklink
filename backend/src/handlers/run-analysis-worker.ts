import { AnalysisJob } from '../models/analysis.model';
import { AnalysisOrchestratorService } from '../services/analysis-orchestrator.service';
import { AnalysisRepository } from '../repositories/analysis.repository';
import { logger } from '../utils/logger';
import { recordMetric } from '../utils/metrics';
import { assertInspectableAccount } from '../utils/inspectable-account';
import {
  DemoCloudWatchService,
  DemoDependencyDiscoveryService,
  DemoDependencyHealthService,
  DemoLambdaDiscoveryService,
  DemoResilienceAnalyzerService,
} from '../demo/demo-services';

export interface RunAnalysisWorkerEvent {
  analysisId: string;
  accountId: string;
}

const repository = new AnalysisRepository();
const realOrchestrator = new AnalysisOrchestratorService({ repository });
/**
 * Demo mode's collaborators are pre-canned data lookups (`demo/demo-services.ts`)
 * — no AWS SDK client, no credentials, nothing to construct per-region — so
 * one shared instance is enough; unlike the real orchestrator, there's no
 * per-region client to scope. `AnalysisOrchestratorService` itself is
 * exactly the same class either way — see docs/demo-mode.md.
 */
const demoOrchestrator = new AnalysisOrchestratorService({
  repository,
  lambdaDiscovery: new DemoLambdaDiscoveryService(),
  dependencyDiscovery: new DemoDependencyDiscoveryService(),
  cloudWatch: new DemoCloudWatchService(),
  dependencyHealth: new DemoDependencyHealthService(),
  resilienceAnalyzer: new DemoResilienceAnalyzerService(),
});

function orchestratorFor(job: AnalysisJob): AnalysisOrchestratorService {
  return job.options?.demo ? demoOrchestrator : realOrchestrator;
}

/**
 * Asynchronously invoked by `start-analysis` (Lambda `InvocationType: 'Event'`,
 * fire-and-forget) to actually run `AnalysisOrchestratorService.runAnalysis`
 * for a job that's already been persisted as `PENDING` — see
 * docs/analysis-orchestration.md. Not exposed via API Gateway; there is no
 * HTTP caller waiting on this, so nothing here returns a value, and any
 * failure is only ever logged.
 *
 * A stand-in for the target Step Functions Distributed Map orchestration
 * (docs/design/DESIGN.md §1): `start-analysis` only needs "something" to receive the job
 * and run it, so swapping this for a state machine execution later doesn't
 * change that handler's contract.
 *
 * `job.options?.demo` selects which `AnalysisOrchestratorService` instance
 * runs the job: the same orchestrator class either way, constructed with
 * either the real AWS-calling collaborators or `demo/demo-services.ts`'s
 * pre-canned equivalents — see docs/demo-mode.md.
 */
export async function handler(event: RunAnalysisWorkerEvent): Promise<void> {
  const { analysisId, accountId } = event;
  logger.info('Analysis worker invoked', { analysisId, accountId });

  const job = await repository.getAnalysisJob(accountId, analysisId);
  if (!job) {
    // Should be unreachable — start-analysis persists the job before invoking
    // this — but there's no HTTP caller to 404, so this is logged instead.
    logger.error('Analysis worker invoked for an unknown job; nothing to run', { analysisId, accountId });
    return;
  }

  try {
    // Backstop for the same check POST /analysis makes, should a job reach
    // the worker some other way (an older job, a manual invoke). Throwing
    // here marks the job FAILED below.
    if (!job.options?.demo) assertInspectableAccount(job.accountId);
    await orchestratorFor(job).runAnalysis(job);
  } catch (error) {
    // runAnalysis already catches and records every per-function and
    // discovery failure internally, finalizing the job either way — this is
    // only a backstop against something unexpected escaping that (a bug, a
    // misconfiguration), so the job isn't left stuck at RUNNING/PENDING.
    const message = error instanceof Error ? error.message : String(error);
    logger.error('Unhandled error running analysis; marking job FAILED', { analysisId, accountId, error: message });
    // runAnalysis's own finalize() never ran (the throw escaped before reaching
    // it), so its usual AnalysisFailed/AnalysisDuration metrics were never
    // emitted for this job — this is the one metric that backstop covers too.
    recordMetric('AnalysisFailed', 1, 'Count', { context: { analysisId, accountId, regions: job.regions, error: message } });
    await repository.putAnalysisJob({ ...job, status: 'FAILED', updatedAt: new Date().toISOString() }).catch((persistError) => {
      logger.error('Failed to persist FAILED status after unhandled analysis error', {
        analysisId,
        error: persistError instanceof Error ? persistError.message : String(persistError),
      });
    });
  }
}
