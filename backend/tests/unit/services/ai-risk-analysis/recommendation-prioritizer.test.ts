import { sortRecommendationsBySeverity } from '../../../../src/services/ai-risk-analysis/recommendation-prioritizer';
import { AiRecommendation, RecommendationSeverity } from '../../../../src/models/ai-risk-analysis.model';

function recommendation(severity: RecommendationSeverity, overrides: Partial<AiRecommendation> = {}): AiRecommendation {
  return {
    title: 'title',
    description: 'description',
    severity,
    affectedDependency: 'arn:aws:lambda:us-east-1:123456789012:function:fn',
    suggestedAWSService: 'APPLICATION_CODE',
    reason: 'reason',
    ...overrides,
  };
}

describe('sortRecommendationsBySeverity', () => {
  it('orders CRITICAL before HIGH before MEDIUM before LOW', () => {
    const result = sortRecommendationsBySeverity([
      recommendation('LOW', { title: 'low' }),
      recommendation('CRITICAL', { title: 'critical' }),
      recommendation('MEDIUM', { title: 'medium' }),
      recommendation('HIGH', { title: 'high' }),
    ]);

    expect(result.map((r) => r.title)).toEqual(['critical', 'high', 'medium', 'low']);
  });

  it('preserves input order for ties (stable sort)', () => {
    const result = sortRecommendationsBySeverity([
      recommendation('HIGH', { title: 'first' }),
      recommendation('HIGH', { title: 'second' }),
    ]);

    expect(result.map((r) => r.title)).toEqual(['first', 'second']);
  });

  it('does not mutate or drop any recommendation', () => {
    const input = [recommendation('LOW'), recommendation('CRITICAL')];
    const result = sortRecommendationsBySeverity(input);
    expect(result).toHaveLength(2);
    expect(input[0].severity).toBe('LOW'); // original array/order untouched
  });
});
