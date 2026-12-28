import { act, renderHook } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { useAnalysisProgress } from '../../src/hooks/useAnalysisProgress';
import { AnalysisSummary } from '../../src/models/analysis.model';

const getAnalysis = vi.fn();
vi.mock('../../src/services/analysis.service', () => ({
  getAnalysis: (...args: unknown[]) => getAnalysis(...args),
}));

function summary(overrides: Partial<AnalysisSummary>): AnalysisSummary {
  return {
    analysisId: 'a-1',
    accountId: '111122223333',
    regions: ['us-east-1'],
    status: 'PENDING',
    totalFunctions: 0,
    completedCount: 0,
    failedCount: 0,
    createdAt: '2026-12-28T00:00:00.000Z',
    updatedAt: '2026-12-28T00:00:00.000Z',
    ...overrides,
  };
}

async function tick(ms: number) {
  await act(async () => {
    await vi.advanceTimersByTimeAsync(ms);
  });
}

describe('useAnalysisProgress', () => {
  beforeEach(() => {
    vi.useFakeTimers();
    getAnalysis.mockReset();
  });
  afterEach(() => vi.useRealTimers());

  it('polls a running analysis until it finishes, then stops', async () => {
    getAnalysis
      .mockResolvedValueOnce(summary({ status: 'RUNNING', totalFunctions: 4, completedCount: 1 }))
      .mockResolvedValueOnce(summary({ status: 'COMPLETED', totalFunctions: 4, completedCount: 4 }));

    const { result } = renderHook(() => useAnalysisProgress(summary({ status: 'PENDING' }), 1000));
    expect(result.current?.status).toBe('PENDING');

    await tick(1000);
    expect(result.current?.status).toBe('RUNNING');
    expect(getAnalysis).toHaveBeenCalledWith('a-1', '111122223333');

    await tick(1000);
    expect(result.current?.status).toBe('COMPLETED');

    await tick(5000);
    expect(getAnalysis).toHaveBeenCalledTimes(2);
  });

  it('never polls a finished analysis', async () => {
    const { result } = renderHook(() => useAnalysisProgress(summary({ status: 'PARTIAL' }), 1000));
    await tick(5000);
    expect(getAnalysis).not.toHaveBeenCalled();
    expect(result.current?.status).toBe('PARTIAL');
  });

  it('keeps polling through a transient error', async () => {
    getAnalysis
      .mockRejectedValueOnce(new Error('network'))
      .mockResolvedValueOnce(summary({ status: 'FAILED' }));

    const { result } = renderHook(() => useAnalysisProgress(summary({ status: 'RUNNING' }), 1000));
    await tick(1000);
    expect(result.current?.status).toBe('RUNNING');
    await tick(1000);
    expect(result.current?.status).toBe('FAILED');
  });
});
