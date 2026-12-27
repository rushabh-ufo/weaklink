/**
 * Frontend-only type for the GET /health response. Defined independently of
 * the backend's own model of the same shape — see docs/api-contract.md for
 * the agreed contract both applications implement separately.
 */
export interface HealthStatus {
  status: string;
}
