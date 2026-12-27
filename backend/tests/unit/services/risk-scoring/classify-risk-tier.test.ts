import { classifyRiskTier } from '../../../../src/services/risk-scoring/classify-risk-tier';
import { RISK_SCORING_MODEL_V1 } from '../../../../src/config/risk-scoring-model';

describe('classifyRiskTier', () => {
  const thresholds = RISK_SCORING_MODEL_V1.tierThresholds;

  it.each([
    [0, 'LOW'],
    [29, 'LOW'],
    [30, 'MEDIUM'],
    [49, 'MEDIUM'],
    [50, 'HIGH'],
    [74, 'HIGH'],
    [75, 'CRITICAL'],
    [100, 'CRITICAL'],
  ])('classifies score %i as %s', (score, expectedTier) => {
    expect(classifyRiskTier(score as number, thresholds)).toBe(expectedTier);
  });

  it('throws for a score outside [0, 100] rather than silently misclassifying', () => {
    expect(() => classifyRiskTier(101, thresholds)).toThrow();
    expect(() => classifyRiskTier(-1, thresholds)).toThrow();
  });
});
