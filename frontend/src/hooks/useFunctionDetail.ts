import { useCallback } from 'react';
import { AsyncState, useAsync } from './useAsync';
import { getFunctionDetails } from '../services/analysis.service';
import { FunctionDetail } from '../models/function.model';

export function useFunctionDetail(analysisId: string | undefined, functionArn: string | undefined): AsyncState<FunctionDetail> {
  const load = useCallback(() => getFunctionDetails(analysisId as string, functionArn as string), [analysisId, functionArn]);
  return useAsync(load, [analysisId, functionArn], Boolean(analysisId && functionArn));
}
