import type { APIGatewayProxyEvent, APIGatewayProxyResult } from 'aws-lambda';
import { okResponse, respondToError } from '../utils/http-response';
import { AnalysisRepository } from '../repositories/analysis.repository';
import { logger } from '../utils/logger';
import { requirePathParameter } from '../utils/request-validation';

const repository = new AnalysisRepository();

/**
 * GET /analysis/{analysisId}/graph
 * The account-wide dependency graph for this analysis, via
 * `AnalysisRepository.getDependencyGraph` — a direct `GetItem`, never a
 * `Scan` (see docs/persistence.md). An analysis that hasn't reached the
 * graph-building stage yet (still running, or failed before it) has no
 * stored graph — this returns an empty graph rather than a 404, since that
 * is a normal, expected state, not an error.
 */
export async function handler(event: APIGatewayProxyEvent): Promise<APIGatewayProxyResult> {
  logger.info('Handling GET /analysis/{analysisId}/graph');

  try {
    const analysisId = requirePathParameter(event.pathParameters?.analysisId, 'analysisId');

    const graph = await repository.getDependencyGraph(analysisId);
    logger.info('Retrieved dependency graph', {
      analysisId,
      found: Boolean(graph),
      nodeCount: graph?.nodes.length ?? 0,
      edgeCount: graph?.edges.length ?? 0,
    });
    return okResponse(graph ?? { analysisId, nodes: [], edges: [] });
  } catch (error) {
    return respondToError(error);
  }
}
