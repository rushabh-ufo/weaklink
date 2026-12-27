import { appConfig, AuthConfig } from '../config/app-config';
import { codeChallengeFor, randomUrlSafeString } from './pkce';

/**
 * Sign-in against the backend's Cognito user pool, using the hosted sign-in
 * pages and the OAuth authorization-code flow with PKCE. Cognito's pages
 * handle the password, the first-login password change, MFA and password
 * reset, so none of that lives here.
 *
 * Only the ID token is kept (API Gateway's Cognito authorizer validates ID
 * tokens), in sessionStorage so it ends with the tab. There is no refresh
 * token: when the ID token expires the user is sent back through the hosted
 * pages, which skip the form while their Cognito session is still valid.
 */

export const CALLBACK_PATH = '/auth/callback';

const TOKEN_KEY = 'weaklink.auth.idToken';
const PENDING_KEY = 'weaklink.auth.pending';

/** Treat a token as expired this long before it actually is, so a request doesn't race the expiry. */
const EXPIRY_SKEW_MS = 60_000;

interface StoredToken {
  idToken: string;
  expiresAt: number;
}

interface PendingLogin {
  state: string;
  verifier: string;
  returnTo: string;
}

export interface AuthClientDeps {
  config: AuthConfig;
  storage: Storage;
  /** Full-page navigation (to Cognito or back to the app). */
  redirect: (url: string) => void;
  origin: string;
  fetchFn: typeof fetch;
  now: () => number;
}

export class AuthError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'AuthError';
  }
}

function jwtExpiryMs(token: string): number {
  const payload = token.split('.')[1];
  if (!payload) throw new AuthError('Malformed ID token');
  const json = atob(payload.replace(/-/g, '+').replace(/_/g, '/'));
  const exp = (JSON.parse(json) as { exp?: unknown }).exp;
  if (typeof exp !== 'number') throw new AuthError('ID token has no expiry');
  return exp * 1000;
}

function readJson<T>(storage: Storage, key: string): T | null {
  const raw = storage.getItem(key);
  if (!raw) return null;
  try {
    return JSON.parse(raw) as T;
  } catch {
    return null;
  }
}

/** Only same-app paths are allowed as a post-login destination, never another origin. */
function safeReturnTo(path: string | undefined): string {
  return path && path.startsWith('/') && !path.startsWith('//') ? path : '/';
}

export function createAuthClient(deps: AuthClientDeps) {
  const { config, storage, redirect, origin, fetchFn, now } = deps;
  const redirectUri = `${origin}${CALLBACK_PATH}`;
  // React StrictMode runs effects twice in development; an authorization
  // code can be redeemed only once, so share the in-flight exchange.
  let inFlight: { search: string; promise: Promise<string> } | null = null;

  function cognito() {
    if (config.mode !== 'cognito') throw new AuthError('Auth is not enabled');
    return config;
  }

  return {
    enabled: config.mode === 'cognito',

    /** The current ID token, or null if signed out or (nearly) expired. */
    getIdToken(): string | null {
      const stored = readJson<StoredToken>(storage, TOKEN_KEY);
      if (!stored || stored.expiresAt - EXPIRY_SKEW_MS <= now()) return null;
      return stored.idToken;
    },

    /** Sends the browser to the hosted sign-in page; it comes back to CALLBACK_PATH. */
    async beginLogin(returnTo: string): Promise<void> {
      const { domain, clientId } = cognito();
      const pending: PendingLogin = {
        state: randomUrlSafeString(),
        verifier: randomUrlSafeString(48),
        returnTo: safeReturnTo(returnTo),
      };
      storage.setItem(PENDING_KEY, JSON.stringify(pending));
      const params = new URLSearchParams({
        response_type: 'code',
        client_id: clientId,
        redirect_uri: redirectUri,
        scope: 'openid email',
        state: pending.state,
        code_challenge_method: 'S256',
        code_challenge: await codeChallengeFor(pending.verifier),
      });
      redirect(`${domain}/oauth2/authorize?${params}`);
    },

    /**
     * Finishes sign-in from the callback URL's query string: checks `state`,
     * redeems the code for tokens and stores the ID token. Resolves to the
     * in-app path the user started from.
     */
    completeLogin(search: string): Promise<string> {
      if (inFlight?.search === search) return inFlight.promise;
      const promise = (async () => {
        const { domain, clientId } = cognito();
        const query = new URLSearchParams(search);
        const error = query.get('error');
        if (error) throw new AuthError(query.get('error_description') ?? error);

        const pending = readJson<PendingLogin>(storage, PENDING_KEY);
        storage.removeItem(PENDING_KEY);
        const code = query.get('code');
        if (!code || !pending || query.get('state') !== pending.state) {
          throw new AuthError('Sign-in response did not match a sign-in started from this tab');
        }

        const response = await fetchFn(`${domain}/oauth2/token`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
          body: new URLSearchParams({
            grant_type: 'authorization_code',
            client_id: clientId,
            code,
            redirect_uri: redirectUri,
            code_verifier: pending.verifier,
          }),
        });
        if (!response.ok) throw new AuthError(`Token exchange failed with status ${response.status}`);
        const tokens = (await response.json()) as { id_token?: string };
        if (!tokens.id_token) throw new AuthError('Token response had no ID token');

        const stored: StoredToken = { idToken: tokens.id_token, expiresAt: jwtExpiryMs(tokens.id_token) };
        storage.setItem(TOKEN_KEY, JSON.stringify(stored));
        return pending.returnTo;
      })();
      inFlight = { search, promise };
      return promise;
    },

    /** Drops the stored token, e.g. after the API rejects it. */
    clearSession(): void {
      storage.removeItem(TOKEN_KEY);
    },

    /** Signs out of this app and of the Cognito hosted session. */
    logout(): void {
      const { domain, clientId } = cognito();
      storage.removeItem(TOKEN_KEY);
      const params = new URLSearchParams({ client_id: clientId, logout_uri: `${origin}/` });
      redirect(`${domain}/logout?${params}`);
    },
  };
}

export type AuthClient = ReturnType<typeof createAuthClient>;

export const authClient: AuthClient = createAuthClient({
  config: appConfig.auth,
  storage: window.sessionStorage,
  redirect: (url) => window.location.assign(url),
  origin: window.location.origin,
  fetchFn: (...args) => fetch(...args),
  now: () => Date.now(),
});
