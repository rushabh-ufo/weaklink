import { useCallback, useState } from 'react';

const STORAGE_KEY = 'weaklink.accountId';

function readStored(): string {
  try {
    return localStorage.getItem(STORAGE_KEY) ?? '';
  } catch {
    // localStorage unavailable — fall back to empty.
    return '';
  }
}

/**
 * The AWS account the dashboard is currently scoped to. Persisted to
 * `localStorage` purely as a per-browser convenience (so a reload doesn't
 * lose it) — never sent anywhere but the backend API calls the caller makes
 * with it. Unlike account, region isn't part of this lookup: an analysis
 * covers one or more regions of its own choosing (`AnalysisSummary.regions`),
 * so "load the latest analysis" only ever needs the account id.
 */
export function useAccount(): [string, (next: string) => void] {
  const [value, setValue] = useState<string>(readStored);

  const update = useCallback((next: string) => {
    setValue(next);
    try {
      localStorage.setItem(STORAGE_KEY, next);
    } catch {
      // best-effort only
    }
  }, []);

  return [value, update];
}
