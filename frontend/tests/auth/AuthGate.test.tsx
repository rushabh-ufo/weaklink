import { render, screen, waitFor } from '@testing-library/react';
import { MemoryRouter, Route, Routes } from 'react-router-dom';
import { describe, expect, it, vi } from 'vitest';
import { AuthClient } from '../../src/auth/auth-client';
import { AuthGate } from '../../src/auth/AuthGate';

function fakeClient(overrides: Partial<AuthClient> = {}): AuthClient {
  return {
    enabled: true,
    getIdToken: vi.fn(() => null),
    beginLogin: vi.fn(() => Promise.resolve()),
    completeLogin: vi.fn(() => Promise.resolve('/')),
    clearSession: vi.fn(),
    logout: vi.fn(),
    ...overrides,
  };
}

function renderAt(path: string, client: AuthClient) {
  return render(
    <MemoryRouter initialEntries={[path]}>
      <AuthGate client={client}>
        <Routes>
          <Route path="/" element={<p>home</p>} />
          <Route path="/graph" element={<p>graph</p>} />
        </Routes>
      </AuthGate>
    </MemoryRouter>,
  );
}

describe('AuthGate', () => {
  it('renders the app untouched when auth is disabled', () => {
    renderAt('/', fakeClient({ enabled: false }));
    expect(screen.getByText('home')).toBeInTheDocument();
  });

  it('renders the app for a signed-in user', () => {
    renderAt('/', fakeClient({ getIdToken: () => 'token' }));
    expect(screen.getByText('home')).toBeInTheDocument();
  });

  it('starts sign-in, remembering the current path, when signed out', async () => {
    const client = fakeClient();
    renderAt('/graph?x=1', client);
    expect(screen.queryByText('graph')).not.toBeInTheDocument();
    await waitFor(() => expect(client.beginLogin).toHaveBeenCalledWith('/graph?x=1'));
  });

  it('completes sign-in on the callback route and navigates back', async () => {
    const tokens: string[] = [];
    const client = fakeClient({
      getIdToken: () => tokens[0] ?? null,
      completeLogin: vi.fn(async () => {
        tokens.push('token');
        return '/graph';
      }),
    });
    renderAt('/auth/callback?code=c&state=s', client);
    expect(await screen.findByText('graph')).toBeInTheDocument();
    expect(client.completeLogin).toHaveBeenCalledWith('?code=c&state=s');
  });

  it('shows the error when sign-in fails', async () => {
    renderAt('/auth/callback?error=x', fakeClient({ completeLogin: () => Promise.reject(new Error('denied')) }));
    expect(await screen.findByRole('alert')).toHaveTextContent('denied');
  });
});
