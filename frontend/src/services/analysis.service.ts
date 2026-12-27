import { apiGet, apiPost } from '../utils/http-client';
import { AnalysisSummary, ListAnalysesPage, StartAnalysisRequest } from '../models/analysis.model';
import { DependencyGraph } from '../models/graph.model';
import { FunctionDetail, FunctionSummary } from '../models/function.model';

export async function startAnalysis(request: StartAnalysisRequest): Promise<AnalysisSummary> {
  return apiPost<StartAnalysisRequest, AnalysisSummary>('/analysis', request);
}

export interface ListAnalysesOptions {
  limit?: number;
  cursor?: string;
}

export async function listAnalyses(accountId: string, options?: ListAnalysesOptions): Promise<ListAnalysesPage> {
  const params = new URLSearchParams({ accountId });
  if (options?.limit !== undefined) params.set('limit', String(options.limit));
  if (options?.cursor) params.set('cursor', options.cursor);
  return apiGet<ListAnalysesPage>(`/analysis?${params.toString()}`);
}

/** The most recent analysis for an account (across whichever regions it covers), or `undefined` if none has been run yet. */
export async function getLatestAnalysis(accountId: string): Promise<AnalysisSummary | undefined> {
  const page = await listAnalyses(accountId, { limit: 1 });
  return page.items[0];
}

export async function getAnalysis(analysisId: string, accountId: string): Promise<AnalysisSummary> {
  const params = new URLSearchParams({ accountId });
  return apiGet<AnalysisSummary>(`/analysis/${analysisId}?${params.toString()}`);
}

export async function getFunctions(analysisId: string): Promise<{ items: FunctionSummary[] }> {
  return apiGet<{ items: FunctionSummary[] }>(`/analysis/${analysisId}/functions`);
}

export async function getFunctionDetails(
  analysisId: string,
  functionArn: string,
): Promise<FunctionDetail> {
  return apiGet<FunctionDetail>(`/analysis/${analysisId}/functions/${encodeURIComponent(functionArn)}`);
}

export async function getDependencyGraph(analysisId: string): Promise<DependencyGraph> {
  return apiGet<DependencyGraph>(`/analysis/${analysisId}/graph`);
}
