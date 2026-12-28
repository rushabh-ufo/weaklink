import type { APIGatewayProxyEvent, APIGatewayProxyResult } from 'aws-lambda';
import { randomUUID } from 'node:crypto';
import { LambdaClient, InvokeCommand } from '@aws-sdk/client-lambda';
import { acceptedResponse, respondToError } from '../utils/http-response';
import { AnalysisRepository } from '../repositories/analysis.repository';
import { AnalysisJob, AnalysisOptions, AnalysisScope } from '../models/analysis.model';
import { loadConfig } from '../config/application-config';
import { logger } from '../utils/logger';
import { recordMetric } from '../utils/metrics';
import { DEMO_ACCOUNT_ID, DEMO_REGION } from '../demo/demo-fixtures';
import { assertInspectableAccount } from '../utils/inspectable-account';
import {
  parseJsonBody,
  parseOptionalBoolean,
  parseOptionalPositiveInt,
  parseOptionalStringArray,
  parseOptionalStringRecord,
  requireAccountId,
  requireRegions,
  RequestValidationError,
} from '../utils/request-validation';

interface StartAnalysisRequestBody {
  accountId?: string;
  regions?: unknown;
  scope?: unknown;
  options?: unknown;
}

const repository = new AnalysisRepository();
const lambdaClient = new LambdaClient({});

function validateScope(raw: unknown): AnalysisScope | undefined {
  if (raw === undefined) {
    return undefined;
  }
  if (typeof raw !== 'object' || raw === null || Array.isArray(raw)) {
    throw new RequestValidationError('INVALID_FIELD', 'scope must be an object.');
  }
  const scope = raw as Record<string, unknown>;
  if (scope.namePrefix !== undefined && typeof scope.namePrefix !== 'string') {
    throw new RequestValidationError('INVALID_FIELD', 'scope.namePrefix must be a string.');
  }
  return {
    namePrefix: scope.namePrefix as string | undefined,
    tags: parseOptionalStringRecord(scope.tags, 'scope.tags'),
    functionArns: parseOptionalStringArray(scope.functionArns, 'scope.functionArns'),
  };
}

function validateOptions(raw: unknown): AnalysisOptions | undefined {
  if (raw === undefined) {
    return undefined;
  }
  if (typeof raw !== 'object' || raw === null || Array.isArray(raw)) {
    throw new RequestValidationError('INVALID_FIELD', 'options must be an object.');
  }
  const options = raw as Record<string, unknown>;
  return {
    lookbackDays: parseOptionalPositiveInt(options.lookbackDays, 'options.lookbackDays'),
    includeUnredactedEnvVars: parseOptionalBoolean(options.includeUnredactedEnvVars, 'options.includeUnredactedEnvVars'),
    enableNarrative: parseOptionalBoolean(options.enableNarrative, 'options.enableNarrative'),
    enableSourceCodeAnalysis: parseOptionalBoolean(options.enableSourceCodeAnalysis, 'options.enableSourceCodeAnalysis'),
    demo: parseOptionalBoolean(options.demo, 'options.demo'),
  };
}

/**
 * Fires the analysis worker Lambda asynchronously (`InvocationType: 'Event'`
 * — returns as soon as AWS accepts the invocation, without waiting for it to
 * run) so `runAnalysis` executes outside this handler's own short API
 * Gateway timeout budget — see docs/analysis-orchestration.md. A failure to
 * even trigger it (bad config, IAM, throttling) is logged rather than
 * failing the request: the job record itself was already durably created,
 * so the request that created it succeeded; it just stays `PENDING`.
 */
async function triggerAnalysisWorker(job: AnalysisJob): Promise<void> {
  const workerFunctionName = loadConfig().runAnalysisWorkerFunctionName;
  if (!workerFunctionName) {
    logger.warn('RUN_ANALYSIS_WORKER_FUNCTION_NAME is not configured; analysis job will remain PENDING', {
      analysisId: job.analysisId,
    });
    return;
  }
  try {
    await lambdaClient.send(
      new InvokeCommand({
        FunctionName: workerFunctionName,
        InvocationType: 'Event',
        Payload: Buffer.from(JSON.stringify({ analysisId: job.analysisId, accountId: job.accountId })),
      }),
    );
    logger.info('Triggered analysis worker', { analysisId: job.analysisId });
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    logger.error('Failed to trigger analysis worker; job remains PENDING', {
      analysisId: job.analysisId,
      error: message,
    });
    recordMetric('AWSAPIErrors', 1, 'Count', {
      dimensions: { Source: 'InvokeWorker' },
      context: { analysisId: job.analysisId, accountId: job.accountId, error: message },
    });
  }
}

/**
 * POST /analysis
 * Creates a new analysis job (`PENDING`) for a given AWS account and one or
 * more regions — `regions` is how a caller configures which regions
 * `AnalysisOrchestratorService.runAnalysis` iterates (discover Lambda
 * functions -> discover dependencies -> collect metrics, once per region;
 * see docs/analysis-orchestration.md) — then asynchronously triggers
 * `run-analysis-worker` to actually run it.
 */
export async function handler(event: APIGatewayProxyEvent): Promise<APIGatewayProxyResult> {
  logger.info('Handling POST /analysis');

  try {
    const body = parseJsonBody<StartAnalysisRequestBody>(event.body);
    const options = validateOptions(body.options);
    const isDemo = options?.demo === true;
    // Demo mode needs no real AWS account: default accountId/regions to the
    // fixed demo identity (see demo/demo-fixtures.ts) so `{ options: { demo:
    // true } }` alone is enough to start a job. Still validated normally if
    // the caller supplies them explicitly, even in demo mode.
    const accountId = isDemo && body.accountId === undefined ? DEMO_ACCOUNT_ID : requireAccountId(body.accountId);
    const regions = isDemo && body.regions === undefined ? [DEMO_REGION] : requireRegions(body.regions);
    // A real scan always runs against the inspection role's account, so any
    // other accountId would only mislabel the results. Demo jobs touch no
    // AWS account and keep whatever label they're given.
    if (!isDemo) assertInspectableAccount(accountId);
    const scope = validateScope(body.scope);

    const now = new Date().toISOString();
    const job: AnalysisJob = {
      analysisId: randomUUID(),
      accountId,
      regions,
      status: 'PENDING',
      scope,
      options,
      totalFunctions: 0,
      completedCount: 0,
      failedCount: 0,
      createdAt: now,
      updatedAt: now,
    };

    await repository.putAnalysisJob(job);
    logger.info('Analysis job created', { analysisId: job.analysisId, accountId, regions });
    await triggerAnalysisWorker(job);
    return acceptedResponse(job);
  } catch (error) {
    return respondToError(error);
  }
}
