import { logger } from './logger';

export interface NormalizedError {
  statusCode: number;
  code: string;
  message: string;
}

const THROTTLING_ERROR_NAMES = new Set([
  'ThrottlingException',
  'TooManyRequestsException',
  'ProvisionedThroughputExceededException',
  'RequestLimitExceeded',
]);

const NOT_FOUND_ERROR_NAMES = new Set(['ResourceNotFoundException', 'NotFoundException']);

const ACCESS_DENIED_ERROR_NAMES = new Set(['AccessDeniedException', 'UnauthorizedException']);

/**
 * Maps an AWS SDK v3 error (or any thrown error) to an HTTP-friendly shape.
 * Business-specific retry/backoff policy lives in the Step Functions design (see docs/architecture.md);
 * this handler only normalizes errors for a single Lambda invocation's response.
 */
export function toNormalizedError(error: unknown): NormalizedError {
  const err = error as { name?: string; message?: string } | undefined;
  const name = err?.name ?? 'UnknownError';
  const message = err?.message ?? 'An unexpected error occurred.';

  logger.error('AWS SDK / handler error', { name, message });

  if (THROTTLING_ERROR_NAMES.has(name)) {
    return { statusCode: 429, code: name, message };
  }
  if (NOT_FOUND_ERROR_NAMES.has(name)) {
    return { statusCode: 404, code: name, message };
  }
  if (ACCESS_DENIED_ERROR_NAMES.has(name)) {
    return { statusCode: 403, code: name, message };
  }
  return { statusCode: 500, code: name, message };
}
