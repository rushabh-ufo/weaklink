import { useHealthCheck } from '../hooks/useHealthCheck';

export function BackendStatusBadge() {
  const health = useHealthCheck();

  const label =
    health.status === 'loading'
      ? 'Checking backend…'
      : health.status === 'ok'
        ? 'Backend reachable'
        : `Backend unreachable (${health.message})`;

  return <span data-testid="backend-status-badge">{label}</span>;
}
