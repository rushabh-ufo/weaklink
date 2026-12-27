import { useMemo } from 'react';
import { FunctionSummary, RiskTier } from '../models/function.model';
import { formatCount } from '../utils/format';

export interface SummaryCounts {
  total: number;
  critical: number;
  high: number;
  medium: number;
  low: number;
}

export function computeSummaryCounts(functions: FunctionSummary[]): SummaryCounts {
  const counts: Record<RiskTier, number> = { LOW: 0, MEDIUM: 0, HIGH: 0, CRITICAL: 0 };
  for (const fn of functions) {
    if (fn.riskTier) counts[fn.riskTier]++;
  }
  return { total: functions.length, critical: counts.CRITICAL, high: counts.HIGH, medium: counts.MEDIUM, low: counts.LOW };
}

const CARDS: Array<{ key: keyof SummaryCounts; label: string; className: string }> = [
  { key: 'total', label: 'Total Lambda Functions', className: 'summary-card--total' },
  { key: 'critical', label: 'Critical Risk', className: 'summary-card--critical' },
  { key: 'high', label: 'High Risk', className: 'summary-card--high' },
  { key: 'medium', label: 'Medium Risk', className: 'summary-card--medium' },
  { key: 'low', label: 'Low Risk', className: 'summary-card--low' },
];

export function SummaryCards({ functions }: { functions: FunctionSummary[] }) {
  const counts = useMemo(() => computeSummaryCounts(functions), [functions]);

  return (
    <div className="summary-cards" data-testid="summary-cards">
      {CARDS.map((card) => (
        <div key={card.key} className={`summary-card ${card.className}`}>
          <span className="summary-card__value">{formatCount(counts[card.key])}</span>
          <span className="summary-card__label">{card.label}</span>
        </div>
      ))}
    </div>
  );
}
