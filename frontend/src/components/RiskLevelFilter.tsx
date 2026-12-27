import { RiskTier } from '../models/function.model';
import { RISK_TIER_ORDER } from '../utils/format';

/** Toggleable risk-tier chips — shared by the functions table and the dependency graph, so "filter by risk level" behaves identically everywhere. */
export function RiskLevelFilter({
  selected,
  onToggle,
  label = 'Filter by risk level',
}: {
  selected: Set<RiskTier>;
  onToggle: (tier: RiskTier) => void;
  label?: string;
}) {
  return (
    <div className="risk-level-filter" role="group" aria-label={label}>
      {RISK_TIER_ORDER.map((tier) => (
        <button
          key={tier}
          type="button"
          className={`chip ${selected.has(tier) ? 'chip--active' : ''}`}
          onClick={() => onToggle(tier)}
          aria-pressed={selected.has(tier)}
        >
          {tier}
        </button>
      ))}
    </div>
  );
}
