import { beforeEach, describe, expect, it, vi } from 'vitest';
import { AuthClientDeps, createAuthClient } from '../../src/auth/auth-client';
import { codeChallengeFor } from '../../src/auth/pkce';
import { readAuthConfig } from '../../src/config/app-config';

const DOMAIN = 'https://weaklink-dev-1.auth.us-east-1.amazoncognito.com';
const NOW = 1_800_000_000_000;

function memoryStorage(): Storage {
  const store = new Map<string, string>();
  return {
    get length() {
      return store.size;
    },
    clear: () => store.clear(),
    getItem: (k) => store.get(k) ?? null,
    key: (i) => Array.from(store.keys())[i] ?? null,
    removeItem: (k) => void store.delete(k),
    setItem: (k, v) => void store.set(k, String(v)),
  };
}

function fakeJwt(expSeconds: number): string {
  const enc = (o: object) => btoa(JSON.stringify(o)).replace(/=+$/, '');
  return `${enc({ alg: 'RS256' })}.${enc({ exp: expSeconds, email: 'a@example.com' })}.sig`;
}

function setup(overrides: Partial<AuthClientDeps> = {}) {
  const deps: AuthClientDeps = {
    config: { mode: 'cognito', domain: DOMAIN, clientId: 'client-1' },
    storage: memoryStorage(),
    redirect: vi.fn(),
    origin: 'http://localhost:5173',
    fetchFn: vi.fn(),
    now: () => NOW,
    ...overrides,
  };
  return { deps, client: createAuthClient(deps) };
}

async function startLogin(client: ReturnType<typeof setup>['client'], deps: AuthClientDeps, returnTo = '/x?y=1') {
  await client.beginLogin(returnTo);
  const url = new URL((deps.redirect as ReturnType<typeof vi.fn>).mock.calls[0][0] as string);
  return url;
}

describe('readAuthConfig', () => {
  it('defaults to none', () => {
    expect(readAuthConfig({})).toEqual({ mode: 'none' });
  });

  it('requires domain and client ID for cognito, and trims a trailing slash', () => {
    expect(() => readAuthConfig({ VITE_AUTH_MODE: 'cognito' })).toThrow(/VITE_COGNITO_DOMAIN/);
    expect(
      readAuthConfig({ VITE_AUTH_MODE: 'cognito', VITE_COGNITO_DOMAIN: `${DOMAIN}/`, VITE_COGNITO_CLIENT_ID: 'c' }),
    ).toEqual({ mode: 'cognito', domain: DOMAIN, clientId: 'c' });
  });

  it('rejects unknown modes', () => {
    expect(() => readAuthConfig({ VITE_AUTH_MODE: 'iam' as never })).toThrow(/VITE_AUTH_MODE/);
  });
});

describe('auth client', () => {
  let ctx: ReturnType<typeof setup>;
  beforeEach(() => {
    ctx = setup();
  });

  it('is disabled when auth mode is none', () => {
    expect(setup({ config: { mode: 'none' } }).client.enabled).toBe(false);
  });

  it('redirects to the hosted authorize endpoint with a PKCE S256 challenge', async () => {
    const url = await startLogin(ctx.client, ctx.deps);
    expect(url.origin + url.pathname).toBe(`${DOMAIN}/oauth2/authorize`);
    expect(url.searchParams.get('response_type')).toBe('code');
    expect(url.searchParams.get('client_id')).toBe('client-1');
    expect(url.searchParams.get('redirect_uri')).toBe('http://localhost:5173/auth/callback');
    expect(url.searchParams.get('code_challenge_method')).toBe('S256');

    const pending = JSON.parse(ctx.deps.storage.getItem('weaklink.auth.pending')!);
    expect(url.searchParams.get('state')).toBe(pending.state);
    expect(url.searchParams.get('code_challenge')).toBe(await codeChallengeFor(pending.verifier));
  });

  it('exchanges the code, stores the ID token and returns the original path', async () => {
    const url = await startLogin(ctx.client, ctx.deps);
    const idToken = fakeJwt(NOW / 1000 + 3600);
    (ctx.deps.fetchFn as ReturnType<typeof vi.fn>).mockResolvedValue(
      new Response(JSON.stringify({ id_token: idToken, access_token: 'a' }), { status: 200 }),
    );

    const returnTo = await ctx.client.completeLogin(`?code=abc&state=${url.searchParams.get('state')}`);

    expect(returnTo).toBe('/x?y=1');
    expect(ctx.client.getIdToken()).toBe(idToken);
    const [tokenUrl, init] = (ctx.deps.fetchFn as ReturnType<typeof vi.fn>).mock.calls[0];
    expect(tokenUrl).toBe(`${DOMAIN}/oauth2/token`);
    const body = new URLSearchParams(init.body as URLSearchParams);
    expect(body.get('grant_type')).toBe('authorization_code');
    expect(body.get('code')).toBe('abc');
    expect(body.get('code_verifier')).toBeTruthy();
  });

  it('redeems a code only once when the callback effect runs twice', async () => {
    const url = await startLogin(ctx.client, ctx.deps);
    (ctx.deps.fetchFn as ReturnType<typeof vi.fn>).mockResolvedValue(
      new Response(JSON.stringify({ id_token: fakeJwt(NOW / 1000 + 3600) }), { status: 200 }),
    );
    const search = `?code=abc&state=${url.searchParams.get('state')}`;
    await Promise.all([ctx.client.completeLogin(search), ctx.client.completeLogin(search)]);
    expect(ctx.deps.fetchFn).toHaveBeenCalledTimes(1);
  });

  it('rejects a callback whose state does not match', async () => {
    await startLogin(ctx.client, ctx.deps);
    await expect(ctx.client.completeLogin('?code=abc&state=forged')).rejects.toThrow(/did not match/);
    expect(ctx.deps.fetchFn).not.toHaveBeenCalled();
  });

  it('surfaces an error returned by Cognito', async () => {
    await expect(ctx.client.completeLogin('?error=access_denied&error_description=nope')).rejects.toThrow('nope');
  });

  it('never returns to another origin after sign-in', async () => {
    const url = await startLogin(ctx.client, ctx.deps, '//evil.example.com/');
    (ctx.deps.fetchFn as ReturnType<typeof vi.fn>).mockResolvedValue(
      new Response(JSON.stringify({ id_token: fakeJwt(NOW / 1000 + 3600) }), { status: 200 }),
    );
    await expect(ctx.client.completeLogin(`?code=c&state=${url.searchParams.get('state')}`)).resolves.toBe('/');
  });

  it('treats a token within a minute of expiry as signed out', () => {
    ctx.deps.storage.setItem(
      'weaklink.auth.idToken',
      JSON.stringify({ idToken: 't', expiresAt: NOW + 30_000 }),
    );
    expect(ctx.client.getIdToken()).toBeNull();
  });

  it('logout clears the token and redirects to the hosted logout endpoint', () => {
    ctx.deps.storage.setItem('weaklink.auth.idToken', JSON.stringify({ idToken: 't', expiresAt: NOW + 3_600_000 }));
    ctx.client.logout();
    expect(ctx.client.getIdToken()).toBeNull();
    const url = new URL((ctx.deps.redirect as ReturnType<typeof vi.fn>).mock.calls[0][0] as string);
    expect(url.origin + url.pathname).toBe(`${DOMAIN}/logout`);
    expect(url.searchParams.get('logout_uri')).toBe('http://localhost:5173/');
  });
});
