import { useEffect, useState } from 'react';
import { getHealth } from '../services/health.service';

export type HealthCheckState =
  | { status: 'loading' }
  | { status: 'ok' }
  | { status: 'error'; message: string };

export function useHealthCheck(): HealthCheckState {
  const [state, setState] = useState<HealthCheckState>({ status: 'loading' });

  useEffect(() => {
    let cancelled = false;

    getHealth()
      .then(() => {
        if (!cancelled) setState({ status: 'ok' });
      })
      .catch((error: unknown) => {
        if (!cancelled) {
          setState({
            status: 'error',
            message: error instanceof Error ? error.message : 'Unknown error',
          });
        }
      });

    return () => {
      cancelled = true;
    };
  }, []);

  return state;
}
