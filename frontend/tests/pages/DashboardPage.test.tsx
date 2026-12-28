import { act, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { DashboardPage } from '../../src/pages/DashboardPage';
import { AnalysisSummary } from '../../src/models/analysis.model';
import { FunctionSummary } from '../../src/models/function.model';

const getLatestAnalysis = vi.fn();
const getFunctions = vi.fn();
const startAnalysis = vi.fn();
const getAnalysis = vi.fn();
vi.mock('../../src/services/analysis.service', () => ({
  getLatestAnalysis: (...args: unknown[]) => getLatestAnalysis(...args),
  getFunctions: (...args: unknown[]) => getFunctions(...args),
  startAnalysis: (...args: unknown[]) => startAnalysis(...args),
  getAnalysis: (...args: unknown[]) => getAnalysis(...args),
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
  startAnalysis.mockReset();
  getAnalysis.mockReset();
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

  it('runs a demo analysis from the UI, shows progress, then the results', async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    try {
      getLatestAnalysis.mockResolvedValue(undefined);
      startAnalysis.mockResolvedValue(analysis({ status: 'PENDING', totalFunctions: 0, completedCount: 0 }));
      getAnalysis
        .mockResolvedValueOnce(analysis({ status: 'RUNNING', totalFunctions: 2, completedCount: 1 }))
        .mockResolvedValueOnce(analysis({ status: 'COMPLETED' }));
      getFunctions.mockResolvedValue({ items: FUNCTIONS });

      render(
        <MemoryRouter>
          <DashboardPage />
        </MemoryRouter>,
      );

      fireEvent.click(screen.getByRole('button', { name: 'New analysis' }));
      fireEvent.click(screen.getByLabelText(/Demo mode/));
      fireEvent.click(screen.getByRole('button', { name: 'Run analysis' }));

      expect(await screen.findByText(/Analysis queued/)).toBeInTheDocument();
      expect(startAnalysis).toHaveBeenCalledWith({ options: { demo: true } });
      // The dashboard switches to the analysis's account (the demo account here).
      expect(screen.getByPlaceholderText('123456789012')).toHaveValue('123456789012');
      expect(getFunctions).not.toHaveBeenCalled();

      await act(async () => {
        await vi.advanceTimersByTimeAsync(3000);
      });
      expect(await screen.findByText(/1 of 2 done/)).toBeInTheDocument();

      await act(async () => {
        await vi.advanceTimersByTimeAsync(3000);
      });
      expect(await screen.findByText('checkout-fn')).toBeInTheDocument();
      expect(getFunctions).toHaveBeenCalledWith('analysis-1');
      expect(screen.queryByText(/Analysis queued|done/)).not.toBeInTheDocument();
    } finally {
      vi.useRealTimers();
    }
  });
});
