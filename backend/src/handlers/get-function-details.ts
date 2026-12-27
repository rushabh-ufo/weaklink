import type { APIGatewayProxyEvent, APIGatewayProxyResult } from 'aws-lambda';
import { okResponse, notFoundResponse, respondToError } from '../utils/http-response';
import { AnalysisRepository } from '../repositories/analysis.repository';
import { logger } from '../utils/logger';
import { requirePathParameter } from '../utils/request-validation';

const repository = new AnalysisRepository();

/**
 * GET /analysis/{analysisId}/functions/{functionArn}
 * Full detail for one function — configuration, dependencies, metrics,
 * dependency health, risk score breakdown, and AI recommendations — via
 * `AnalysisRepository.getFunctionAnalysisResult`, a direct `GetItem` by
 * (analysisId, functionArn), never a `Query` over every function in the
 * analysis (see docs/persistence.md). `functionArn` is the function's full
 * ARN (URL-encoded if it contains characters that require it).
 */
export async function handler(event: APIGatewayProxyEvent): Promise<APIGatewayProxyResult> {
  logger.info('Handling GET /analysis/{analysisId}/functions/{functionArn}');

  try {
    const analysisId = requirePathParameter(event.pathParameters?.analysisId, 'analysisId');
    const functionArn = decodeURIComponent(requirePathParameter(event.pathParameters?.functionArn, 'functionArn'));

    const result = await repository.getFunctionAnalysisResult(analysisId, functionArn);
    if (!result) {
      logger.info('Function detail not found', { analysisId, functionArn });
      return notFoundResponse(`Function detail for ${functionArn} in analysis ${analysisId} was not found.`);
    }
    logger.info('Retrieved function detail', { analysisId, functionArn, analysisStatus: result.analysisStatus });
    return okResponse(result);
  } catch (error) {
    return respondToError(error);
  }
}
