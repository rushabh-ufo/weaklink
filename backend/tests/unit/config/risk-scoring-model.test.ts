import { RISK_SCORING_MODEL_V1 } from '../../../src/config/risk-scoring-model';

describe('RISK_SCORING_MODEL_V1', () => {
  it('sums every factor\'s maximum contribution to exactly 100', () => {
    const w = RISK_SCORING_MODEL_V1.weights;
    const total =
      w.errorRate.maxContribution +
      w.throttleRate.maxContribution +
      w.dependencyCount.maxContribution +
      w.synchronousDependencyRatio.maxContribution +
      w.dependencyHealth.maxContribution +
      w.missingDlq.maxContribution +
      w.missingRetryConfig.maxContribution +
      Math.max(w.timeoutHygiene.atPlatformMaxPenalty, w.timeoutHygiene.atUnmodifiedDefaultPenalty) +
      w.durationTimeoutRatio.maxContribution +
      w.directServiceCoupling.maxContribution +
      Math.max(...w.highFanOut.tiers.map((t) => t.contribution)) +
      w.singlePointOfFailure.maxContribution;

    expect(total).toBe(100);
  });

  it('partitions [0, 100] into the four tiers with no gaps or overlaps', () => {
    const sorted = [...RISK_SCORING_MODEL_V1.tierThresholds].sort((a, b) => a.minScore - b.minScore);

    expect(sorted[0].minScore).toBe(0);
    expect(sorted[sorted.length - 1].maxScore).toBe(100);
    for (let i = 1; i < sorted.length; i++) {
      expect(sorted[i].minScore).toBe(sorted[i - 1].maxScore + 1);
    }
  });

  it('defines exactly the four required tiers at the specified boundaries', () => {
    expect(RISK_SCORING_MODEL_V1.tierThresholds).toEqual(
      expect.arrayContaining([
        { tier: 'LOW', minScore: 0, maxScore: 29 },
        { tier: 'MEDIUM', minScore: 30, maxScore: 49 },
        { tier: 'HIGH', minScore: 50, maxScore: 74 },
        { tier: 'CRITICAL', minScore: 75, maxScore: 100 },
      ]),
    );
  });

  it('orders highFanOut tiers from highest threshold to lowest, ending in a zero-contribution floor', () => {
    const tiers = RISK_SCORING_MODEL_V1.weights.highFanOut.tiers;
    for (let i = 1; i < tiers.length; i++) {
      expect(tiers[i].minDependencyCount).toBeLessThan(tiers[i - 1].minDependencyCount);
    }
    expect(tiers[tiers.length - 1]).toMatchObject({ minDependencyCount: 0, contribution: 0 });
  });
});
