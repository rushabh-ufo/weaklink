import { useCallback } from 'react';
import { AsyncState, useAsync } from './useAsync';
import { getFunctions } from '../services/analysis.service';
import { FunctionSummary } from '../models/function.model';

/** Every function in one analysis, unfiltered — the table/summary cards filter and sort this client-side. */
export function useFunctions(analysisId: string | undefined): AsyncState<FunctionSummary[]> {
  const load = useCallback(async () => (await getFunctions(analysisId as string)).items, [analysisId]);
  return useAsync(load, [analysisId], Boolean(analysisId));
}
