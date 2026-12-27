import { Recommendation, RiskScoreResult } from '../models/risk-result.model';

/**
 * Generates a prioritized, rule-based list of recommendations from a function's
 * risk factor breakdown (spec FR-REC-1..3). Deterministic and rule-table driven;
 * any future AI-assisted narrative phrasing (Amazon Bedrock) is additive and
 * layered on top of this output, never a replacement for it (see docs/architecture.md).
 * Not yet implemented.
 */
export class RecommendationService {
  generate(_risk: RiskScoreResult): Recommendation[] {
    throw new Error('RecommendationService.generate is not implemented yet.');
  }
}
