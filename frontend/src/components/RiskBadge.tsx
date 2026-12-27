import { RiskTier } from '../models/function.model';

const TIER_CLASS: Record<RiskTier, string> = {
  LOW: 'risk-badge risk-badge--low',
  MEDIUM: 'risk-badge risk-badge--medium',
  HIGH: 'risk-badge risk-badge--high',
  CRITICAL: 'risk-badge risk-badge--critical',
};

export function RiskBadge({ tier }: { tier: RiskTier | undefined }) {
  if (!tier) {
    return <span className="risk-badge risk-badge--none">—</span>;
  }
  return <span className={TIER_CLASS[tier]}>{tier}</span>;
}
