const REDACTED_PLACEHOLDER = '***REDACTED***';

const SECRET_LIKE_KEY_PATTERN =
  /(SECRET|TOKEN|PASSWORD|PASSWD|API[_-]?KEY|PRIVATE[_-]?KEY|CREDENTIAL|ACCESS[_-]?KEY|CONN(ECTION)?STRING)/i;

/**
 * An AWS ARN is a resource *identifier*, not a credential — a variable like
 * `DB_CREDENTIALS_SECRET_ARN=arn:aws:secretsmanager:...:secret:prod-db-AbC123`
 * has a secret-like key (by design — that's how developers name these) but a
 * value that is safe to keep, and dependency discovery needs it intact to
 * detect the Secrets Manager/SSM/etc. dependency it points at.
 */
const ARN_VALUE_PATTERN = /^arn:aws:/i;

/**
 * Redacts environment variable values whose keys look secret-like (spec NFR-SEC-1),
 * except where the value itself is an ARN (see above). Redaction happens
 * before the values are ever persisted — callers should not store the raw
 * `Environment.Variables` map without passing it through this first.
 */
export function redactEnvironmentVariables(
  variables: Record<string, string> | undefined,
  includeUnredacted = false,
): Record<string, string> {
  if (!variables) {
    return {};
  }
  if (includeUnredacted) {
    return { ...variables };
  }

  const redacted: Record<string, string> = {};
  for (const [key, value] of Object.entries(variables)) {
    const looksSecret = SECRET_LIKE_KEY_PATTERN.test(key) && !ARN_VALUE_PATTERN.test(value);
    redacted[key] = looksSecret ? REDACTED_PLACEHOLDER : value;
  }
  return redacted;
}
