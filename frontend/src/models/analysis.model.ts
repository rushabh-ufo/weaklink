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

export interface StartAnalysisRequest {
  accountId: string;
  regions: string[];
  scope?: {
    namePrefix?: string;
    tags?: Record<string, string>;
    functionArns?: string[];
  };
  options?: {
    lookbackDays?: number;
    includeUnredactedEnvVars?: boolean;
    enableNarrative?: boolean;
  };
}
