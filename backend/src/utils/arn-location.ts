export interface ArnLocation {
  accountId?: string;
  region?: string;
}

/**
 * Extracts the account/region segments from an ARN (`arn:partition:service:region:account:resource`)
 * — used to populate `DependencyGraphNode.accountId`/`region` for a
 * dependency target node. Some services' ARNs leave region and/or account
 * blank (e.g. S3 bucket ARNs: `arn:aws:s3:::my-bucket`) — those come back
 * `undefined` here, and the caller is expected to fall back to a sensible
 * default (see `AnalysisOrchestratorService.buildDependencyGraph`) rather
 * than treat an empty string as a real answer.
 */
export function parseArnLocation(arn: string): ArnLocation {
  if (!arn.startsWith('arn:')) {
    return {};
  }
  const parts = arn.split(':');
  if (parts.length < 5) {
    return {};
  }
  return {
    region: parts[3] || undefined,
    accountId: parts[4] || undefined,
  };
}
