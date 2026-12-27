import { render, screen, waitFor } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';
import { BackendStatusBadge } from '../../src/components/BackendStatusBadge';

describe('BackendStatusBadge', () => {
  it('shows "Backend reachable" once the health check resolves', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn().mockResolvedValue({
        ok: true,
        json: async () => ({ status: 'ok' }),
      }),
    );

    render(<BackendStatusBadge />);

    await waitFor(() =>
      expect(screen.getByTestId('backend-status-badge')).toHaveTextContent('Backend reachable'),
    );

    vi.unstubAllGlobals();
  });
});
