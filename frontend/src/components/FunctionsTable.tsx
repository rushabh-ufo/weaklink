import { MouseEvent, useMemo, useState } from 'react';
import { FunctionSummary, RiskTier } from '../models/function.model';
import { RiskBadge } from './RiskBadge';
import { RiskLevelFilter } from './RiskLevelFilter';
import { formatCount, formatPercent, formatScore, RISK_TIER_ORDER } from '../utils/format';

export type SortKey =
  | 'functionName'
  | 'runtime'
  | 'dependencyCount'
  | 'errorRatePercent'
  | 'throttleRatePercent'
  | 'riskScore'
  | 'riskTier';

export type SortDirection = 'asc' | 'desc';

export interface FunctionsTableFilters {
  searchText: string;
  riskLevels: Set<RiskTier>;
  runtime: string;
  service: string;
}

export const EMPTY_FILTERS: FunctionsTableFilters = {
  searchText: '',
  riskLevels: new Set(),
  runtime: '',
  service: '',
};

const COLUMNS: Array<{ key: SortKey; label: string }> = [
  { key: 'functionName', label: 'Function' },
  { key: 'runtime', label: 'Runtime' },
  { key: 'dependencyCount', label: 'Dependencies' },
  { key: 'errorRatePercent', label: 'Error Rate' },
  { key: 'throttleRatePercent', label: 'Throttle Rate' },
  { key: 'riskScore', label: 'Risk Score' },
  { key: 'riskTier', label: 'Risk Level' },
];

export function matchesFilters(fn: FunctionSummary, filters: FunctionsTableFilters): boolean {
  if (filters.searchText && !fn.functionName.toLowerCase().includes(filters.searchText.toLowerCase())) {
    return false;
  }
  if (filters.riskLevels.size > 0 && (!fn.riskTier || !filters.riskLevels.has(fn.riskTier))) {
    return false;
  }
  if (filters.runtime && fn.runtime !== filters.runtime) {
    return false;
  }
  if (filters.service && !fn.dependencyTargetTypes.includes(filters.service)) {
    return false;
  }
  return true;
}

function sortValue(fn: FunctionSummary, key: SortKey): number | string | null {
  switch (key) {
    case 'functionName':
      return fn.functionName.toLowerCase();
    case 'runtime':
      return fn.runtime.toLowerCase();
    case 'dependencyCount':
      return fn.dependencyCount;
    case 'errorRatePercent':
      return fn.errorRatePercent;
    case 'throttleRatePercent':
      return fn.throttleRatePercent;
    case 'riskScore':
      return fn.riskScore ?? null;
    case 'riskTier':
      return fn.riskTier ? RISK_TIER_ORDER.indexOf(fn.riskTier) : null;
  }
}

/** Nulls (no data — e.g. a FAILED function with no risk score) always sort last, regardless of direction. */
export function compareFunctions(a: FunctionSummary, b: FunctionSummary, key: SortKey, direction: SortDirection): number {
  const av = sortValue(a, key);
  const bv = sortValue(b, key);
  if (av === null && bv === null) return a.functionName.localeCompare(b.functionName);
  if (av === null) return 1;
  if (bv === null) return -1;
  const cmp = typeof av === 'string' ? av.localeCompare(bv as string) : (av as number) - (bv as number);
  return direction === 'asc' ? cmp : -cmp;
}

function distinctSorted(values: string[]): string[] {
  return Array.from(new Set(values)).sort((a, b) => a.localeCompare(b));
}

export function FunctionsTable({
  functions,
  onSelectFunction,
}: {
  functions: FunctionSummary[];
  onSelectFunction: (functionArn: string) => void;
}) {
  const [filters, setFilters] = useState<FunctionsTableFilters>(EMPTY_FILTERS);
  const [sortKey, setSortKey] = useState<SortKey>('riskScore');
  const [sortDirection, setSortDirection] = useState<SortDirection>('desc');

  const runtimes = useMemo(() => distinctSorted(functions.map((f) => f.runtime)), [functions]);
  const services = useMemo(() => distinctSorted(functions.flatMap((f) => f.dependencyTargetTypes)), [functions]);

  const visible = useMemo(() => {
    return functions
      .filter((fn) => matchesFilters(fn, filters))
      .slice()
      .sort((a, b) => compareFunctions(a, b, sortKey, sortDirection));
  }, [functions, filters, sortKey, sortDirection]);

  function toggleSort(key: SortKey) {
    if (key === sortKey) {
      setSortDirection((d) => (d === 'asc' ? 'desc' : 'asc'));
    } else {
      setSortKey(key);
      setSortDirection('asc');
    }
  }

  function toggleRiskLevel(tier: RiskTier) {
    setFilters((prev) => {
      const next = new Set(prev.riskLevels);
      if (next.has(tier)) next.delete(tier);
      else next.add(tier);
      return { ...prev, riskLevels: next };
    });
  }

  /** The function-name button is the actual accessible control; the row's own onClick is just a larger mouse target for the same action, so it must not double-fire when the button itself was clicked. */
  function handleNameClick(event: MouseEvent<HTMLButtonElement>, functionArn: string) {
    event.stopPropagation();
    onSelectFunction(functionArn);
  }

  return (
    <div className="functions-table-wrapper">
      <div className="functions-table__filters">
        <input
          type="search"
          placeholder="Search by function name…"
          value={filters.searchText}
          onChange={(e) => setFilters((prev) => ({ ...prev, searchText: e.target.value }))}
          aria-label="Search by function name"
        />

        <RiskLevelFilter selected={filters.riskLevels} onToggle={toggleRiskLevel} />

        <select
          value={filters.runtime}
          onChange={(e) => setFilters((prev) => ({ ...prev, runtime: e.target.value }))}
          aria-label="Filter by runtime"
        >
          <option value="">All runtimes</option>
          {runtimes.map((runtime) => (
            <option key={runtime} value={runtime}>
              {runtime}
            </option>
          ))}
        </select>

        <select
          value={filters.service}
          onChange={(e) => setFilters((prev) => ({ ...prev, service: e.target.value }))}
          aria-label="Filter by AWS service dependency"
        >
          <option value="">All service dependencies</option>
          {services.map((service) => (
            <option key={service} value={service}>
              {service}
            </option>
          ))}
        </select>

        {(filters.searchText || filters.riskLevels.size > 0 || filters.runtime || filters.service) && (
          <button type="button" className="link-button" onClick={() => setFilters(EMPTY_FILTERS)}>
            Clear filters
          </button>
        )}
      </div>

      <p className="functions-table__count">
        Showing {formatCount(visible.length)} of {formatCount(functions.length)} functions
      </p>

      <div className="functions-table__scroll">
        <table className="functions-table">
          <thead>
            <tr>
              {COLUMNS.map((col) => (
                <th key={col.key}>
                  <button type="button" className="functions-table__sort-button" onClick={() => toggleSort(col.key)}>
                    {col.label}
                    {sortKey === col.key ? <span aria-hidden="true">{sortDirection === 'asc' ? ' ▲' : ' ▼'}</span> : null}
                  </button>
                </th>
              ))}
            </tr>
          </thead>
          <tbody>
            {visible.map((fn) => (
              <tr key={fn.functionArn} className="functions-table__row" onClick={() => onSelectFunction(fn.functionArn)}>
                <td>
                  <button type="button" className="functions-table__name" onClick={(e) => handleNameClick(e, fn.functionArn)}>
                    {fn.functionName}
                  </button>
                  {fn.analysisStatus !== 'COMPLETE' && (
                    <span className={`status-tag status-tag--${fn.analysisStatus.toLowerCase()}`}>{fn.analysisStatus}</span>
                  )}
                </td>
                <td>{fn.runtime}</td>
                <td>{formatCount(fn.dependencyCount)}</td>
                <td>{formatPercent(fn.errorRatePercent)}</td>
                <td>{formatPercent(fn.throttleRatePercent)}</td>
                <td>{formatScore(fn.riskScore)}</td>
                <td>
                  <RiskBadge tier={fn.riskTier} />
                </td>
              </tr>
            ))}
            {visible.length === 0 && (
              <tr>
                <td colSpan={COLUMNS.length} className="functions-table__empty">
                  No functions match the current filters.
                </td>
              </tr>
            )}
          </tbody>
        </table>
      </div>
    </div>
  );
}
