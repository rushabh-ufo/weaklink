import type { APIGatewayProxyResult } from 'aws-lambda';
import { loadConfig } from '../config/application-config';
import { toNormalizedError } from './aws-error-handler';
import { RequestValidationError } from './request-validation';
import { logger } from './logger';

function corsHeaders(): Record<string, string> {
  let allowedOrigin = '*';
  try {
    allowedOrigin = loadConfig().allowedOrigin;
  } catch {
    // fall back to '*' if config cannot be loaded (e.g. missing env vars in a unit test)
  }
  return {
    'Content-Type': 'application/json',
    'Access-Control-Allow-Origin': allowedOrigin,
  };
}

export function jsonResponse(statusCode: number, body: unknown): APIGatewayProxyResult {
  return {
    statusCode,
    headers: corsHeaders(),
    body: JSON.stringify(body),
  };
}

export function okResponse(body: unknown): APIGatewayProxyResult {
  return jsonResponse(200, body);
}

export function acceptedResponse(body: unknown): APIGatewayProxyResult {
  return jsonResponse(202, body);
}

export function notFoundResponse(message: string): APIGatewayProxyResult {
  return jsonResponse(404, { code: 'NOT_FOUND', message });
}

export function errorResponse(statusCode: number, code: string, message: string): APIGatewayProxyResult {
  return jsonResponse(statusCode, { code, message });
}

/**
 * The one place every handler's top-level `catch` should route through, so
 * every error — bad input or an AWS/unexpected failure — becomes the same
 * `{ code, message }` envelope with the right status code, and is logged
 * exactly once. `RequestValidationError` (`utils/request-validation.ts`) is
 * the caller's fault (400, logged at `warn`); anything else falls through
 * to `toNormalizedError` (`utils/aws-error-handler.ts`), which already logs
 * at `error` and maps common AWS SDK failure names to 429/404/403/500.
 */
export function respondToError(error: unknown): APIGatewayProxyResult {
  if (error instanceof RequestValidationError) {
    logger.warn('Request validation failed', { code: error.code, message: error.message });
    return errorResponse(400, error.code, error.message);
  }
  const normalized = toNormalizedError(error);
  return errorResponse(normalized.statusCode, normalized.code, normalized.message);
}
