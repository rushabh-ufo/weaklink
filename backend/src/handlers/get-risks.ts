import type { APIGatewayProxyEvent, APIGatewayProxyResult } from 'aws-lambda';
import { okResponse, respondToError } from '../utils/http-response';
import { AnalysisRepository } from '../repositories/analysis.repository';
import { logger } from '../utils/logger';
import { parseEnumListParam, requirePathParameter, RISK_TIERS } from '../utils/request-validation';

const repository = new AnalysisRepository();

/**
 * GET /analysis/{analysisId}/risks?riskLevel=HIGH,CRITICAL
 * Lists risk scores for every successfully-scored function in this
 * analysis, via `AnalysisRepository.getRiskSummaries` — one `Query`
 * against the analysis's own partition, projected down to just the
 * risk-summary fields (see docs/persistence.md), never a `Scan`.
 * Optionally filtered by `riskLevel` (comma-separated `RiskTier` values).
 */
export async function handler(event: APIGatewayProxyEvent): Promise<APIGatewayProxyResult> {
  logger.info('Handling GET /analysis/{analysisId}/risks');

  try {
    const analysisId = requirePathParameter(event.pathParameters?.analysisId, 'analysisId');
    const riskLevels = parseEnumListParam(event.queryStringParameters?.riskLevel, RISK_TIERS, 'riskLevel');

    const summaries = await repository.getRiskSummaries(analysisId);
    const items = riskLevels ? summaries.filter((s) => riskLevels.includes(s.riskTier)) : summaries;

    logger.info('Listed risk summaries', { analysisId, count: items.length, riskLevels });
    return okResponse({ analysisId, items });
  } catch (error) {
    return respondToError(error);
  }
}
