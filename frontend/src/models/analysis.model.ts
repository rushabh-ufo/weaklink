/**
 * Frontend-only models for the /analysis endpoints, independently defined
 * from the backend's models per docs/api-contract.md. Do not import backend
 * types here.
 */
export type AnalysisStatus = 'PENDING' | 'RUNNING' | 'COMPLETED' | 'PARTIAL' | 'FAILED';

export interface AnalysisSummary {
  analysisId: string;
  accountId: string;
  /** Every AWS region this analysis covers — see docs/analysis-orchestration.md's multi-region loop. */
  regions: string[];
  status: AnalysisStatus;
  totalFunctions: number;
  completedCount: number;
  failedCount: number;
  createdAt: string;
  updatedAt: string;
}

export interface ListAnalysesPage {
  items: AnalysisSummary[];
  nextCursor?: string;
}

export const TERMINAL_STATUSES: readonly AnalysisStatus[] = ['COMPLETED', 'PARTIAL', 'FAILED'];

export function isTerminalStatus(status: AnalysisStatus): boolean {
  return TERMINAL_STATUSES.includes(status);
}

export interface StartAnalysisRequest {
  /** Optional only with `options.demo`, which defaults it to the demo account. */
  accountId?: string;
  /** Optional only with `options.demo`, which defaults it to the demo region. */
  regions?: string[];
  scope?: {
    namePrefix?: string;
    tags?: Record<string, string>;
    functionArns?: string[];
  };
  options?: {
    lookbackDays?: number;
    includeUnredactedEnvVars?: boolean;
    enableNarrative?: boolean;
    enableSourceCodeAnalysis?: boolean;
    demo?: boolean;
  };
}
