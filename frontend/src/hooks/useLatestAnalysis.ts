import { useCallback } from 'react';
import { AsyncState, useAsync } from './useAsync';
import { getLatestAnalysis } from '../services/analysis.service';
import { AnalysisSummary } from '../models/analysis.model';

/** The most recent analysis for an account — `data: undefined` (a resolved `ok` state) means none has ever been run. */
export function useLatestAnalysis(accountId: string): AsyncState<AnalysisSummary | undefined> {
  const load = useCallback(() => getLatestAnalysis(accountId), [accountId]);
  return useAsync(load, [accountId], Boolean(accountId));
}
