import { ReactNode, useEffect, useState } from 'react';
import { useLocation, useNavigate } from 'react-router-dom';
import { AuthClient, authClient as defaultAuthClient, CALLBACK_PATH } from './auth-client';

/**
 * Renders its children only for a signed-in user when auth is enabled;
 * otherwise sends the browser to the hosted sign-in page. Also handles the
 * sign-in callback route. With auth disabled it renders children as-is.
 * Must sit inside the router.
 */
export function AuthGate({ children, client = defaultAuthClient }: { children: ReactNode; client?: AuthClient }) {
  const location = useLocation();

  if (!client.enabled) return <>{children}</>;
  if (location.pathname === CALLBACK_PATH) return <AuthCallback client={client} />;
  if (!client.getIdToken()) return <RedirectToLogin client={client} returnTo={location.pathname + location.search} />;
  return <>{children}</>;
}

function RedirectToLogin({ client, returnTo }: { client: AuthClient; returnTo: string }) {
  useEffect(() => {
    void client.beginLogin(returnTo);
  }, [client, returnTo]);
  return <p className="auth-status">Redirecting to sign-in…</p>;
}

function AuthCallback({ client }: { client: AuthClient }) {
  const location = useLocation();
  const navigate = useNavigate();
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    let cancelled = false;
    client
      .completeLogin(location.search)
      .then((returnTo) => {
        if (!cancelled) navigate(returnTo, { replace: true });
      })
      .catch((err: unknown) => {
        if (!cancelled) setError(err instanceof Error ? err.message : 'Sign-in failed');
      });
    return () => {
      cancelled = true;
    };
  }, [client, location.search, navigate]);

  if (!error) return <p className="auth-status">Signing in…</p>;
  return (
    <main className="auth-status">
      <p role="alert">Sign-in failed: {error}</p>
      <button type="button" onClick={() => void client.beginLogin('/')}>
        Try again
      </button>
    </main>
  );
}

export function SignOutButton({ client = defaultAuthClient }: { client?: AuthClient }) {
  if (!client.enabled) return null;
  return (
    <button type="button" className="sign-out" onClick={() => client.logout()}>
      Sign out
    </button>
  );
}
