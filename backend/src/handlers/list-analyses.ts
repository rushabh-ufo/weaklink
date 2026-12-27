import type { APIGatewayProxyEvent, APIGatewayProxyResult } from 'aws-lambda';
import { okResponse, respondToError } from '../utils/http-response';
import { AnalysisRepository } from '../repositories/analysis.repository';
import { logger } from '../utils/logger';
import { parsePositiveIntParam, requireAccountId } from '../utils/request-validation';

const repository = new AnalysisRepository();

/**
 * GET /analysis?accountId=...&limit=...&cursor=...
 * Lists analysis jobs for the given account, most-recent-first (across
 * whichever regions each individual job covers — see
 * docs/analysis-orchestration.md), via `AnalysisRepository.listAnalysisJobs`
 * — a single bounded `Query` against GSI2 (see docs/persistence.md).
 * `limit` defaults to 25; when there are more results, the response
 * includes `nextCursor` to pass back as `cursor`.
 */
export async function handler(event: APIGatewayProxyEvent): Promise<APIGatewayProxyResult> {
  logger.info('Handling GET /analysis');

  try {
    const accountId = requireAccountId(event.queryStringParameters?.accountId);
    const limit = parsePositiveIntParam(event.queryStringParameters?.limit, 'limit');
    const cursor = event.queryStringParameters?.cursor;

    const page = await repository.listAnalysisJobs(accountId, { limit, cursor });
    logger.info('Listed analysis jobs', { accountId, count: page.items.length, hasMore: Boolean(page.nextCursor) });
    return okResponse(page);
  } catch (error) {
    return respondToError(error);
  }
}
