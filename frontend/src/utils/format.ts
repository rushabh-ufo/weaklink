import { RiskTier } from '../models/function.model';

/** Ascending severity — index doubles as a sort weight. */
export const RISK_TIER_ORDER: RiskTier[] = ['LOW', 'MEDIUM', 'HIGH', 'CRITICAL'];

export function formatPercent(value: number | null | undefined): string {
  return value === null || value === undefined ? '—' : `${value.toFixed(2)}%`;
}

export function formatScore(value: number | null | undefined): string {
  return value === null || value === undefined ? '—' : value.toFixed(0);
}

export function formatCount(value: number): string {
  return value.toLocaleString();
}
