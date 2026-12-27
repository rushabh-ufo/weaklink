import { RiskFactor } from '../models/function.model';

/** Every factor, most-contributing first — the ordering that makes "why this score" legible. */
export function sortByContribution(factors: RiskFactor[]): RiskFactor[] {
  return factors.slice().sort((a, b) => b.weightedContribution - a.weightedContribution);
}

/** The factors that actually moved the score (contribution > 0), most-contributing first, capped at `limit` — the short "why" summary above the full breakdown. */
export function topRiskFactors(factors: RiskFactor[], limit = 3): RiskFactor[] {
  return sortByContribution(factors)
    .filter((f) => f.weightedContribution > 0)
    .slice(0, limit);
}

/** 0-100 — how much of this factor's ceiling was actually used, for a visual contribution bar. */
export function contributionPercent(factor: RiskFactor): number {
  return factor.maxContribution > 0 ? Math.round((factor.weightedContribution / factor.maxContribution) * 100) : 0;
}
