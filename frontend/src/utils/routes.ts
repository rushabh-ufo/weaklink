/** Centralizes route-path construction so the URL shape only needs to change in one place. */
export function functionDetailPath(analysisId: string, functionArn: string): string {
  return `/analysis/${encodeURIComponent(analysisId)}/functions/${encodeURIComponent(functionArn)}`;
}

export function graphPath(analysisId: string): string {
  return `/analysis/${encodeURIComponent(analysisId)}/graph`;
}
