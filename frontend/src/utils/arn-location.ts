export interface ArnLocation {
  accountId?: string;
  region?: string;
}

/**
 * Extracts the account/region segments from an ARN (`arn:partition:service:region:account:resource`)
 * — used by `buildLocalGraph` to populate `GraphNode.accountId`/`region` for
 * the function detail page's local graph (the account-wide graph already
 * gets this from the backend). Some services' ARNs leave region and/or
 * account blank (e.g. S3 bucket ARNs: `arn:aws:s3:::my-bucket`) — those come
 * back `undefined` here; the caller falls back to a sensible default rather
 * than treating an empty string as a real answer.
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
