import { useCallback } from 'react';
import { AsyncState, useAsync } from './useAsync';
import { getDependencyGraph } from '../services/analysis.service';
import { DependencyGraph } from '../models/graph.model';

export function useDependencyGraph(analysisId: string | undefined): AsyncState<DependencyGraph> {
  const load = useCallback(() => getDependencyGraph(analysisId as string), [analysisId]);
  return useAsync(load, [analysisId], Boolean(analysisId));
}
