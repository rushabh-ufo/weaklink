import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { DashboardPage } from '../../src/pages/DashboardPage';
import { AnalysisSummary } from '../../src/models/analysis.model';
import { FunctionSummary } from '../../src/models/function.model';

const getLatestAnalysis = vi.fn();
const getFunctions = vi.fn();
vi.mock('../../src/services/analysis.service', () => ({
  getLatestAnalysis: (...args: unknown[]) => getLatestAnalysis(...args),
  getFunctions: (...args: unknown[]) => getFunctions(...args),
}));
vi.mock('../../src/services/health.service', () => ({
  getHealth: () => Promise.resolve({ status: 'ok' }),
}));

function analysis(overrides: Partial<AnalysisSummary> = {}): AnalysisSummary {
  return {
    analysisId: 'analysis-1',
    accountId: '123456789012',
    regions: ['us-east-1'],
    status: 'COMPLETED',
    totalFunctions: 2,
    completedCount: 2,
    failedCount: 0,
    createdAt: '2026-09-01T00:00:00.000Z',
    updatedAt: '2026-09-01T01:00:00.000Z',
    ...overrides,
  };
}

const FUNCTIONS: FunctionSummary[] = [
  {
    functionArn: 'arn:a',
    functionName: 'checkout-fn',
    analysisStatus: 'COMPLETE',
    runtime: 'nodejs22.x',
    dependencyCount: 2,
    dependencyTargetTypes: ['SQS'],
    errorRatePercent: 1.2,
    throttleRatePercent: 0,
    riskTier: 'HIGH',
    riskScore: 70,
  },
];

beforeEach(() => {
  localStorage.clear();
  getLatestAnalysis.mockReset();
  getFunctions.mockReset();
});

afterEach(() => {
  vi.clearAllMocks();
});

describe('DashboardPage', () => {
  it('loads the latest analysis and functions once an account id is submitted, and shows the summary + table', async () => {
    getLatestAnalysis.mockResolvedValue(analysis());
    getFunctions.mockResolvedValue({ items: FUNCTIONS });

    render(
      <MemoryRouter>
        <DashboardPage />
      </MemoryRouter>,
    );

    fireEvent.change(screen.getByPlaceholderText('123456789012'), { target: { value: '123456789012' } });
    fireEvent.click(screen.getByRole('button', { name: 'Load latest analysis' }));

    expect(getLatestAnalysis).toHaveBeenCalledWith('123456789012');
    await waitFor(() => expect(getFunctions).toHaveBeenCalledWith('analysis-1'));
    expect(await screen.findByText('checkout-fn')).toBeInTheDocument();
    expect(screen.getByTestId('summary-cards')).toHaveTextContent('1');
    expect(screen.getByText('Regions: us-east-1')).toBeInTheDocument();
  });

  it('shows a message when no analysis has been run yet for the account', async () => {
    getLatestAnalysis.mockResolvedValue(undefined);

    render(
      <MemoryRouter>
        <DashboardPage />
      </MemoryRouter>,
    );

    fireEvent.change(screen.getByPlaceholderText('123456789012'), { target: { value: '123456789012' } });
    fireEvent.click(screen.getByRole('button', { name: 'Load latest analysis' }));

    expect(await screen.findByText(/No analysis has been run yet/)).toBeInTheDocument();
    expect(getFunctions).not.toHaveBeenCalled();
  });
});
