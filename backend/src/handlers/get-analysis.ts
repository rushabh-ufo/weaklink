import type { APIGatewayProxyEvent, APIGatewayProxyResult } from 'aws-lambda';
import { okResponse, notFoundResponse, respondToError } from '../utils/http-response';
import { AnalysisRepository } from '../repositories/analysis.repository';
import { logger } from '../utils/logger';
import { requireAccountId, requirePathParameter } from '../utils/request-validation';

const repository = new AnalysisRepository();

/**
 * GET /analysis/{analysisId}?accountId=...
 * Returns one analysis job's status/progress — a direct `GetItem` by id
 * (`AnalysisRepository.getAnalysisJob`, see docs/persistence.md).
 * `accountId` is required because the job record's storage key includes it
 * (see docs/persistence.md); `region` is not part of the key — a job's
 * `regions` list is one of its own fields, since one job can cover several
 * regions (see docs/analysis-orchestration.md).
 */
export async function handler(event: APIGatewayProxyEvent): Promise<APIGatewayProxyResult> {
  logger.info('Handling GET /analysis/{analysisId}');

  try {
    const analysisId = requirePathParameter(event.pathParameters?.analysisId, 'analysisId');
    const accountId = requireAccountId(event.queryStringParameters?.accountId);

    const job = await repository.getAnalysisJob(accountId, analysisId);
    if (!job) {
      logger.info('Analysis not found', { analysisId, accountId });
      return notFoundResponse(`Analysis ${analysisId} was not found.`);
    }
    logger.info('Retrieved analysis job', { analysisId, status: job.status });
    return okResponse(job);
  } catch (error) {
    return respondToError(error);
  }
}
