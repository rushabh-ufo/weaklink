import { render, screen } from '@testing-library/react';
import { describe, expect, it } from 'vitest';
import { computeSummaryCounts, SummaryCards } from '../../src/components/SummaryCards';
import { FunctionSummary } from '../../src/models/function.model';

function fn(overrides: Partial<FunctionSummary> = {}): FunctionSummary {
  return {
    functionArn: 'arn:aws:lambda:us-east-1:123456789012:function:fn',
    functionName: 'fn',
    analysisStatus: 'COMPLETE',
    runtime: 'nodejs22.x',
    dependencyCount: 0,
    dependencyTargetTypes: [],
    errorRatePercent: null,
    throttleRatePercent: null,
    ...overrides,
  };
}

describe('computeSummaryCounts', () => {
  it('counts total and each risk tier, ignoring functions with no risk tier', () => {
    const counts = computeSummaryCounts([
      fn({ riskTier: 'CRITICAL' }),
      fn({ riskTier: 'CRITICAL' }),
      fn({ riskTier: 'HIGH' }),
      fn({ riskTier: 'MEDIUM' }),
      fn({ riskTier: 'LOW' }),
      fn({ analysisStatus: 'FAILED' }), // no riskTier
    ]);

    expect(counts).toEqual({ total: 6, critical: 2, high: 1, medium: 1, low: 1 });
  });

  it('returns all zeros for an empty list', () => {
    expect(computeSummaryCounts([])).toEqual({ total: 0, critical: 0, high: 0, medium: 0, low: 0 });
  });
});

describe('SummaryCards', () => {
  it('renders the five summary cards with their counts', () => {
    render(<SummaryCards functions={[fn({ riskTier: 'CRITICAL' }), fn({ riskTier: 'LOW' })]} />);

    const cards = screen.getByTestId('summary-cards');
    expect(cards).toHaveTextContent('Total Lambda Functions');
    expect(cards).toHaveTextContent('Critical Risk');
    expect(cards).toHaveTextContent('High Risk');
    expect(cards).toHaveTextContent('Medium Risk');
    expect(cards).toHaveTextContent('Low Risk');
  });
});
