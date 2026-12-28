import { authClient } from '../auth/auth-client';
import { appConfig } from '../config/app-config';

export class ApiError extends Error {
  constructor(
    public readonly statusCode: number,
    message: string,
  ) {
    super(message);
    this.name = 'ApiError';
  }
}

function currentPath(): string {
  return window.location.pathname + window.location.search;
}

/**
 * Adds the signed-in user's ID token when auth is enabled. If there is no
 * valid token (it expired mid-session), starts sign-in again instead of
 * sending a request that would only come back 401.
 */
function authHeaders(method: string, path: string): Record<string, string> {
  if (!authClient.enabled) return {};
  const token = authClient.getIdToken();
  if (!token) {
    void authClient.beginLogin(currentPath());
    throw new ApiError(401, `${method} ${path}: session expired, signing in again`);
  }
  return { Authorization: `Bearer ${token}` };
}

/** The backend's `{ code, message }` error envelope message when there is one, e.g. a 400's validation reason. */
async function errorMessage(response: Response, method: string, path: string): Promise<string> {
  try {
    const body = (await response.json()) as { message?: unknown };
    if (typeof body.message === 'string' && body.message) return body.message;
  } catch {
    // not JSON; fall through
  }
  return `${method} ${path} failed with status ${response.status}`;
}

export interface RequestOptions {
  /** For the API's unauthenticated routes (GET /health): send no token and never trigger sign-in. */
  public?: boolean;
}

async function request<T>(method: string, path: string, init: RequestInit = {}, opts: RequestOptions = {}): Promise<T> {
  const response = await fetch(`${appConfig.apiBaseUrl}${path}`, {
    ...init,
    method,
    headers: { ...(init.headers as Record<string, string>), ...(opts.public ? {} : authHeaders(method, path)) },
  });
  if (response.status === 401 && authClient.enabled && !opts.public) {
    // The API rejected the token (revoked, or the pool was redeployed).
    authClient.clearSession();
    void authClient.beginLogin(currentPath());
  }
  if (!response.ok) {
    throw new ApiError(response.status, await errorMessage(response, method, path));
  }
  return (await response.json()) as T;
}

export async function apiGet<T>(path: string, opts?: RequestOptions): Promise<T> {
  return request<T>('GET', path, {}, opts);
}

export async function apiPost<TRequest, TResponse>(path: string, body: TRequest): Promise<TResponse> {
  return request<TResponse>('POST', path, {
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
  });
}
