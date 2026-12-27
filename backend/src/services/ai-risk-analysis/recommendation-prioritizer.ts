import { AiRecommendation, RecommendationSeverity } from '../../models/ai-risk-analysis.model';

const SEVERITY_RANK: Record<RecommendationSeverity, number> = {
  CRITICAL: 3,
  HIGH: 2,
  MEDIUM: 1,
  LOW: 0,
};

/**
 * Orders recommendations by `severity` (CRITICAL first), stable on ties.
 * Severity itself is either the model's own judgment (validated to be one
 * of the four known levels — see `ai-risk-analysis-response.parser.ts`) or,
 * on the deterministic template path, computed the same way the risk engine
 * classifies its own overall score (see
 * `ai-risk-analysis-template.generator.ts`) — but the *ordering* of the
 * final array is always applied here, uniformly, regardless of source, so a
 * model can't bury a CRITICAL recommendation at the bottom of the list by
 * simply listing it last.
 */
export function sortRecommendationsBySeverity(recommendations: AiRecommendation[]): AiRecommendation[] {
  return recommendations
    .map((recommendation, index) => ({ recommendation, index }))
    .sort((a, b) => SEVERITY_RANK[b.recommendation.severity] - SEVERITY_RANK[a.recommendation.severity] || a.index - b.index)
    .map(({ recommendation }) => recommendation);
}
