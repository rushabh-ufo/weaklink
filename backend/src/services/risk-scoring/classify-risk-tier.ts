import { RiskTier } from '../../models/risk-result.model';
import { RiskTierThreshold } from '../../models/risk-scoring-config.model';

/**
 * Maps a 0–100 score to its risk tier using the model's threshold table.
 * Pure and total: every integer in [0, 100] matches exactly one tier given a
 * correctly-formed `RiskScoringModel.tierThresholds` (see
 * tests/unit/config/risk-scoring-model.test.ts for the invariant check).
 */
export function classifyRiskTier(score: number, tierThresholds: RiskTierThreshold[]): RiskTier {
  const match = tierThresholds.find((t) => score >= t.minScore && score <= t.maxScore);
  if (!match) {
    throw new Error(
      `Score ${score} did not match any tier threshold — tierThresholds must partition [0, 100] with no gaps`,
    );
  }
  return match.tier;
}
