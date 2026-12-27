/**
 * Shared request-validation helpers for API handlers. Every validator throws
 * `RequestValidationError` on bad input rather than returning a response
 * directly, so a handler can validate everything up front in a straight
 * line and let one `catch` (via `respondToError`, `utils/http-response.ts`)
 * turn the first failure into a consistent 400 response — the same pattern
 * every handler uses for AWS/unexpected errors via `toNormalizedError`.
 */
export class RequestValidationError extends Error {
  constructor(
    public readonly code: string,
    message: string,
  ) {
    super(message);
    this.name = 'RequestValidationError';
  }
}

/** The four `RiskTier` values (`models/risk-result.model.ts`) — kept in sync by hand; not derived, since `RiskTier` is a plain union type with no runtime representation. */
export const RISK_TIERS = ['LOW', 'MEDIUM', 'HIGH', 'CRITICAL'] as const;

/** The `DependencyTargetType` values (`models/dependency.model.ts`) — kept in sync by hand, same reasoning as `RISK_TIERS`. */
export const DEPENDENCY_TARGET_TYPES = [
  'S3',
  'DYNAMODB',
  'DYNAMODB_STREAMS',
  'SQS',
  'SNS',
  'EVENTBRIDGE',
  'API_GATEWAY',
  'STEP_FUNCTIONS',
  'KINESIS',
  'AMAZON_MQ',
  'MSK',
  'SECRETS_MANAGER',
  'SSM_PARAMETER',
  'LAMBDA',
  'OTHER',
] as const;

function isNonEmpty(value: string | undefined | null): value is string {
  return value !== undefined && value !== null && value.trim().length > 0;
}

export function requireString(value: string | undefined, fieldName: string): string {
  if (!isNonEmpty(value)) {
    throw new RequestValidationError('MISSING_REQUIRED_FIELD', `${fieldName} is required.`);
  }
  return value.trim();
}

const ACCOUNT_ID_PATTERN = /^\d{12}$/;

/** A 12-digit AWS account id — the same shape every account/region-scoped endpoint expects. */
export function requireAccountId(value: string | undefined, fieldName = 'accountId'): string {
  const accountId = requireString(value, fieldName);
  if (!ACCOUNT_ID_PATTERN.test(accountId)) {
    throw new RequestValidationError('INVALID_FIELD', `${fieldName} must be a 12-digit AWS account id.`);
  }
  return accountId;
}

const REGION_PATTERN = /^[a-z]{2}(-gov)?-[a-z]+-\d$/;

/** An AWS region identifier, e.g. `us-east-1`, `eu-west-2`, `us-gov-west-1`. */
export function requireRegion(value: string | undefined, fieldName = 'region'): string {
  const region = requireString(value, fieldName);
  if (!REGION_PATTERN.test(region)) {
    throw new RequestValidationError('INVALID_FIELD', `${fieldName} must be a valid AWS region, e.g. "us-east-1".`);
  }
  return region;
}

/**
 * A non-empty list of AWS region identifiers — how a caller configures
 * which regions `AnalysisOrchestratorService.runAnalysis` iterates (see
 * docs/analysis-orchestration.md). Each element is validated the same way
 * `requireRegion` validates a single one; duplicates are removed (an
 * accidental repeat shouldn't scan the same region twice) but order is
 * otherwise preserved.
 */
export function requireRegions(value: unknown, fieldName = 'regions'): string[] {
  if (!Array.isArray(value) || value.length === 0) {
    throw new RequestValidationError('MISSING_REQUIRED_FIELD', `${fieldName} must be a non-empty array of AWS regions.`);
  }
  if (value.some((v) => typeof v !== 'string')) {
    throw new RequestValidationError('INVALID_FIELD', `${fieldName} must be an array of strings.`);
  }
  const regions = value as string[];
  const invalid = regions.filter((region) => !REGION_PATTERN.test(region));
  if (invalid.length > 0) {
    throw new RequestValidationError(
      'INVALID_FIELD',
      `${fieldName} contains invalid AWS region(s): ${invalid.join(', ')}.`,
    );
  }
  return Array.from(new Set(regions));
}

/**
 * Path parameters get their own error code, distinct from `requireString`'s
 * `MISSING_REQUIRED_FIELD`: API Gateway only invokes a handler once its
 * route (including path parameters) has matched, so a missing one here
 * signals a routing/deployment problem rather than something a client can
 * fix by sending different input — worth telling apart in logs/alarms.
 */
export function requirePathParameter(value: string | undefined, fieldName: string): string {
  if (!isNonEmpty(value)) {
    throw new RequestValidationError('MISSING_PATH_PARAMETER', `${fieldName} is required.`);
  }
  return value;
}

/**
 * Parses a comma-separated query parameter into a deduplicated list,
 * validated against a closed set of allowed values — used for filters like
 * `riskLevel`/`service`. Returns `undefined` when the parameter wasn't
 * given at all (meaning "don't filter on this dimension"), distinct from an
 * empty/invalid value, which is rejected outright rather than silently
 * ignored or silently matching nothing.
 */
export function parseEnumListParam<T extends string>(
  raw: string | undefined,
  allowed: readonly T[],
  fieldName: string,
): T[] | undefined {
  if (!isNonEmpty(raw)) {
    return undefined;
  }
  const values = Array.from(new Set(raw.split(',').map((v) => v.trim()).filter(Boolean)));
  const invalid = values.filter((v) => !(allowed as readonly string[]).includes(v));
  if (invalid.length > 0) {
    throw new RequestValidationError(
      'INVALID_QUERY_PARAMETER',
      `${fieldName} contains invalid value(s): ${invalid.join(', ')}. Allowed values: ${allowed.join(', ')}.`,
    );
  }
  return values as T[];
}

/** A comma-separated free-text list (e.g. `runtime`) — no closed vocabulary, just split/trim/dedupe. */
export function parseStringListParam(raw: string | undefined): string[] | undefined {
  if (!isNonEmpty(raw)) {
    return undefined;
  }
  return Array.from(new Set(raw.split(',').map((v) => v.trim()).filter(Boolean)));
}

/**
 * Parses an optional pagination-style query parameter (e.g. `limit`) as a
 * positive integer. Unlike the other `require*`/`parse*` validators, a
 * missing, non-numeric, or non-positive value is treated the same as "not
 * given" — `undefined`, letting the caller's own default apply — rather than
 * a 400: a malformed `limit` shouldn't block an otherwise-valid list request.
 */
export function parsePositiveIntParam(raw: string | undefined, _fieldName: string): number | undefined {
  if (!isNonEmpty(raw)) {
    return undefined;
  }
  const parsed = Number(raw);
  return Number.isInteger(parsed) && parsed > 0 ? parsed : undefined;
}

export function parseOptionalBoolean(value: unknown, fieldName: string): boolean | undefined {
  if (value === undefined) {
    return undefined;
  }
  if (typeof value !== 'boolean') {
    throw new RequestValidationError('INVALID_FIELD', `${fieldName} must be a boolean.`);
  }
  return value;
}

export function parseOptionalPositiveInt(value: unknown, fieldName: string): number | undefined {
  if (value === undefined) {
    return undefined;
  }
  if (typeof value !== 'number' || !Number.isInteger(value) || value <= 0) {
    throw new RequestValidationError('INVALID_FIELD', `${fieldName} must be a positive integer.`);
  }
  return value;
}

export function parseOptionalStringArray(value: unknown, fieldName: string): string[] | undefined {
  if (value === undefined) {
    return undefined;
  }
  if (!Array.isArray(value) || value.some((v) => typeof v !== 'string')) {
    throw new RequestValidationError('INVALID_FIELD', `${fieldName} must be an array of strings.`);
  }
  return value;
}

export function parseOptionalStringRecord(value: unknown, fieldName: string): Record<string, string> | undefined {
  if (value === undefined) {
    return undefined;
  }
  if (typeof value !== 'object' || value === null || Array.isArray(value)) {
    throw new RequestValidationError('INVALID_FIELD', `${fieldName} must be an object of string values.`);
  }
  const entries = Object.entries(value as Record<string, unknown>);
  if (entries.some(([, v]) => typeof v !== 'string')) {
    throw new RequestValidationError('INVALID_FIELD', `${fieldName} must be an object of string values.`);
  }
  return value as Record<string, string>;
}

export function parseJsonBody<T>(body: string | null): T {
  if (!isNonEmpty(body ?? undefined)) {
    return {} as T;
  }
  try {
    return JSON.parse(body as string) as T;
  } catch {
    throw new RequestValidationError('INVALID_REQUEST_BODY', 'Request body must be valid JSON.');
  }
}
