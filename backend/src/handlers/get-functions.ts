import type { APIGatewayProxyEvent, APIGatewayProxyResult } from 'aws-lambda';
import { okResponse, respondToError } from '../utils/http-response';
import { AnalysisRepository } from '../repositories/analysis.repository';
import { FunctionAnalysisResult } from '../models/analysis.model';
import { logger } from '../utils/logger';
import {
  DEPENDENCY_TARGET_TYPES,
  parseEnumListParam,
  parseStringListParam,
  requirePathParameter,
  RISK_TIERS,
} from '../utils/request-validation';

const repository = new AnalysisRepository();

function matchesFilters(
  result: FunctionAnalysisResult,
  riskLevels: (typeof RISK_TIERS)[number][] | undefined,
  services: (typeof DEPENDENCY_TARGET_TYPES)[number][] | undefined,
  runtimes: string[] | undefined,
): boolean {
  if (riskLevels && (!result.risk || !riskLevels.includes(result.risk.riskLevel))) {
    return false;
  }
  if (services && !result.dependencies.some((d) => services.includes(d.targetType))) {
    return false;
  }
  if (runtimes && !runtimes.includes(result.config.runtime)) {
    return false;
  }
  return true;
}

/**
 * GET /analysis/{analysisId}/functions?riskLevel=HIGH,CRITICAL&service=SQS&runtime=nodejs22.x
 * Lists every function covered by this analysis — including the fields the
 * dashboard's summary table needs (runtime, dependency count/types, error
 * and throttle rate, risk tier/score) — via
 * `AnalysisRepository.getFunctionAnalysisResults`, one `Query` against the
 * analysis's own partition (see docs/persistence.md), never a `Scan`. Every
 * field returned here is already present on the `FunctionAnalysisResult`
 * that single `Query` reads, so this list costs nothing beyond that one read
 * — no separate metrics/dependency lookups. A function whose own analysis
 * `FAILED` has no risk or metrics to report and is returned with
 * `riskTier`/`riskScore` omitted, `errorRatePercent`/`throttleRatePercent`
 * `null` (and never matches a `riskLevel` filter).
 *
 * Optional filters (each comma-separated for OR-within-dimension; multiple
 * query parameters combine with AND):
 * - `riskLevel` — one or more `RiskTier` values (LOW/MEDIUM/HIGH/CRITICAL)
 * - `service` — one or more `DependencyTargetType` values (e.g. SQS, DYNAMODB);
 *   matches a function with at least one dependency of that type, in either direction
 * - `runtime` — one or more exact Lambda runtime identifiers (e.g. `nodejs22.x`)
 */
export async function handler(event: APIGatewayProxyEvent): Promise<APIGatewayProxyResult> {
  logger.info('Handling GET /analysis/{analysisId}/functions');

  try {
    const analysisId = requirePathParameter(event.pathParameters?.analysisId, 'analysisId');
    const riskLevels = parseEnumListParam(event.queryStringParameters?.riskLevel, RISK_TIERS, 'riskLevel');
    const services = parseEnumListParam(event.queryStringParameters?.service, DEPENDENCY_TARGET_TYPES, 'service');
    const runtimes = parseStringListParam(event.queryStringParameters?.runtime);

    const results = await repository.getFunctionAnalysisResults(analysisId);
    const filtered = results.filter((r) => matchesFilters(r, riskLevels, services, runtimes));

    const items = filtered.map((result) => ({
      functionArn: result.functionArn,
      functionName: result.functionName,
      analysisStatus: result.analysisStatus,
      runtime: result.config.runtime,
      dependencyCount: result.dependencies.length,
      dependencyTargetTypes: Array.from(new Set(result.dependencies.map((d) => d.targetType))),
      errorRatePercent: result.metrics?.errorRatePercent ?? null,
      throttleRatePercent: result.metrics?.throttleRatePercent ?? null,
      ...(result.risk ? { riskTier: result.risk.riskLevel, riskScore: result.risk.overallRiskScore } : {}),
    }));

    logger.info('Listed functions', {
      analysisId,
      totalCount: results.length,
      filteredCount: items.length,
      riskLevels,
      services,
      runtimes,
    });
    return okResponse({ analysisId, items });
  } catch (error) {
    return respondToError(error);
  }
}
