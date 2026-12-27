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

async function request<T>(method: string, path: string, init: RequestInit = {}): Promise<T> {
  const response = await fetch(`${appConfig.apiBaseUrl}${path}`, {
    ...init,
    method,
    headers: { ...(init.headers as Record<string, string>), ...authHeaders(method, path) },
  });
  if (response.status === 401 && authClient.enabled) {
    // The API rejected the token (revoked, or the pool was redeployed).
    authClient.clearSession();
    void authClient.beginLogin(currentPath());
  }
  if (!response.ok) {
    throw new ApiError(response.status, `${method} ${path} failed with status ${response.status}`);
  }
  return (await response.json()) as T;
}

export async function apiGet<T>(path: string): Promise<T> {
  return request<T>('GET', path);
}

export async function apiPost<TRequest, TResponse>(path: string, body: TRequest): Promise<TResponse> {
  return request<TResponse>('POST', path, {
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
  });
}
