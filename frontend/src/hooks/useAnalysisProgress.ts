import { useEffect, useState } from 'react';
import { AnalysisSummary, isTerminalStatus } from '../models/analysis.model';
import { getAnalysis } from '../services/analysis.service';

export const POLL_INTERVAL_MS = 3000;

/**
 * Keeps an analysis up to date while it's still PENDING or RUNNING, by
 * re-reading `GET /analysis/{id}` every few seconds, and stops once it
 * reaches COMPLETED, PARTIAL or FAILED. A finished analysis is returned as
 * is, with no requests. A failed poll is retried on the next tick, so a
 * brief network error doesn't stop progress updates.
 */
export function useAnalysisProgress(
  analysis: AnalysisSummary | undefined,
  intervalMs = POLL_INTERVAL_MS,
): AnalysisSummary | undefined {
  const [current, setCurrent] = useState(analysis);

  // A different analysis, or a fresher copy of it, replaces whatever we were
  // tracking. Keyed on id + updatedAt rather than object identity, so a
  // caller that rebuilds an equal object on every render doesn't loop.
  const incomingKey = analysis ? `${analysis.analysisId}@${analysis.updatedAt}` : '';
  useEffect(() => {
    setCurrent(analysis);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [incomingKey]);

  const analysisId = current?.analysisId;
  const accountId = current?.accountId;
  const running = current !== undefined && !isTerminalStatus(current.status);

  useEffect(() => {
    if (!running || !analysisId || !accountId) return;
    let cancelled = false;
    const timer = setInterval(() => {
      getAnalysis(analysisId, accountId)
        .then((next) => {
          if (!cancelled) setCurrent(next);
        })
        .catch(() => {
          // transient; try again next tick
        });
    }, intervalMs);
    return () => {
      cancelled = true;
      clearInterval(timer);
    };
  }, [running, analysisId, accountId, intervalMs]);

  return current;
}
