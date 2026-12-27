import { fireEvent, render, screen, within } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';
import { compareFunctions, EMPTY_FILTERS, FunctionsTable, matchesFilters } from '../../src/components/FunctionsTable';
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

const FUNCTIONS: FunctionSummary[] = [
  fn({ functionArn: 'arn:a', functionName: 'checkout-fn', runtime: 'nodejs22.x', dependencyTargetTypes: ['SQS'], riskTier: 'HIGH', riskScore: 70 }),
  fn({ functionArn: 'arn:b', functionName: 'billing-fn', runtime: 'python3.13', dependencyTargetTypes: ['DYNAMODB'], riskTier: 'CRITICAL', riskScore: 95 }),
  fn({ functionArn: 'arn:c', functionName: 'notify-fn', runtime: 'nodejs22.x', dependencyTargetTypes: ['SNS'], analysisStatus: 'FAILED' }),
];

describe('matchesFilters', () => {
  it('filters by search text case-insensitively', () => {
    expect(matchesFilters(FUNCTIONS[0], { ...EMPTY_FILTERS, searchText: 'CHECKOUT' })).toBe(true);
    expect(matchesFilters(FUNCTIONS[1], { ...EMPTY_FILTERS, searchText: 'CHECKOUT' })).toBe(false);
  });

  it('filters by risk level, excluding functions with no risk tier', () => {
    const filters = { ...EMPTY_FILTERS, riskLevels: new Set<'HIGH'>(['HIGH']) };
    expect(matchesFilters(FUNCTIONS[0], filters)).toBe(true);
    expect(matchesFilters(FUNCTIONS[1], filters)).toBe(false);
    expect(matchesFilters(FUNCTIONS[2], filters)).toBe(false);
  });

  it('filters by runtime', () => {
    expect(matchesFilters(FUNCTIONS[0], { ...EMPTY_FILTERS, runtime: 'nodejs22.x' })).toBe(true);
    expect(matchesFilters(FUNCTIONS[1], { ...EMPTY_FILTERS, runtime: 'nodejs22.x' })).toBe(false);
  });

  it('filters by AWS service dependency', () => {
    expect(matchesFilters(FUNCTIONS[0], { ...EMPTY_FILTERS, service: 'SQS' })).toBe(true);
    expect(matchesFilters(FUNCTIONS[1], { ...EMPTY_FILTERS, service: 'SQS' })).toBe(false);
  });
});

describe('compareFunctions', () => {
  it('sorts numerically ascending/descending, treating missing values as always-last', () => {
    const sortedAsc = [...FUNCTIONS].sort((a, b) => compareFunctions(a, b, 'riskScore', 'asc'));
    expect(sortedAsc.map((f) => f.functionName)).toEqual(['checkout-fn', 'billing-fn', 'notify-fn']);

    const sortedDesc = [...FUNCTIONS].sort((a, b) => compareFunctions(a, b, 'riskScore', 'desc'));
    expect(sortedDesc.map((f) => f.functionName)).toEqual(['billing-fn', 'checkout-fn', 'notify-fn']);
  });

  it('sorts alphabetically by function name', () => {
    const sorted = [...FUNCTIONS].sort((a, b) => compareFunctions(a, b, 'functionName', 'asc'));
    expect(sorted.map((f) => f.functionName)).toEqual(['billing-fn', 'checkout-fn', 'notify-fn']);
  });
});

describe('FunctionsTable', () => {
  it('renders one row per function and calls onSelectFunction with the ARN when a row is clicked', () => {
    const onSelectFunction = vi.fn();
    render(<FunctionsTable functions={FUNCTIONS} onSelectFunction={onSelectFunction} />);

    const row = screen.getByText('checkout-fn').closest('tr')!;
    fireEvent.click(row);

    expect(onSelectFunction).toHaveBeenCalledWith('arn:a');
  });

  it('filters the visible rows by search text', () => {
    render(<FunctionsTable functions={FUNCTIONS} onSelectFunction={vi.fn()} />);

    fireEvent.change(screen.getByLabelText('Search by function name'), { target: { value: 'billing' } });

    expect(screen.getByText('billing-fn')).toBeInTheDocument();
    expect(screen.queryByText('checkout-fn')).not.toBeInTheDocument();
    expect(screen.getByText('Showing 1 of 3 functions')).toBeInTheDocument();
  });

  it('filters by risk level chip', () => {
    render(<FunctionsTable functions={FUNCTIONS} onSelectFunction={vi.fn()} />);

    fireEvent.click(screen.getByRole('button', { name: 'CRITICAL' }));

    expect(screen.getByText('billing-fn')).toBeInTheDocument();
    expect(screen.queryByText('checkout-fn')).not.toBeInTheDocument();
    expect(screen.queryByText('notify-fn')).not.toBeInTheDocument();
  });

  it('re-sorts rows when a column header is clicked', () => {
    render(<FunctionsTable functions={FUNCTIONS} onSelectFunction={vi.fn()} />);

    fireEvent.click(screen.getByRole('button', { name: /^Function/ }));

    const rows = screen.getAllByRole('row').slice(1); // skip header row
    expect(within(rows[0]).getByText('billing-fn')).toBeInTheDocument();
  });
});
