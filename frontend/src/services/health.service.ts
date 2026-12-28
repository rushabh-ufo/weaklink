import { apiGet } from '../utils/http-client';
import { HealthStatus } from '../models/health.model';

export async function getHealth(): Promise<HealthStatus> {
  return apiGet<HealthStatus>('/health', { public: true });
}
