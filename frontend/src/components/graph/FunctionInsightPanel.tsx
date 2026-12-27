import { Link } from 'react-router-dom';
import { useFunctionDetail } from '../../hooks/useFunctionDetail';
import { RiskBadge } from '../RiskBadge';
import { formatPercent, formatScore } from '../../utils/format';
import { functionDetailPath } from '../../utils/routes';

/**
 * Compact panel shown alongside the graph when a Lambda node is clicked —
 * risk score, error rate, dependencies, and recommendations, per the
 * dashboard's "clicking a Lambda node" requirement. Deliberately a summary,
 * not the full function detail page (config, metrics breakdown, dependency
 * health, factor-by-factor scoring) — a link to the full page covers that.
 */
export function FunctionInsightPanel({
  analysisId,
  functionArn,
  onClose,
}: {
  analysisId: string;
  functionArn: string;
  onClose: () => void;
}) {
  const state = useFunctionDetail(analysisId, functionArn);

  return (
    <aside className="function-insight-panel" aria-label="Function insight">
      <div className="function-insight-panel__header">
        <h2>Function detail</h2>
        <button type="button" className="link-button" onClick={onClose}>
          Close
        </button>
      </div>

      {state.status === 'loading' && <p className="dashboard__hint">Loading…</p>}
      {state.status === 'error' && <p className="dashboard__error">Failed to load: {state.message}</p>}

      {state.status === 'ok' && (
        <>
          <p className="function-insight-panel__name">{state.data.functionName}</p>
          <code className="function-detail__arn">{state.data.functionArn}</code>

          {state.data.errorReason && <p className="dashboard__error">{state.data.errorReason}</p>}

          <dl className="kv-grid">
            <dt>Risk score</dt>
            <dd>
              {formatScore(state.data.risk?.overallRiskScore)} / 100 <RiskBadge tier={state.data.risk?.riskLevel} />
            </dd>
            <dt>Error rate</dt>
            <dd>{formatPercent(state.data.metrics?.errorRatePercent)}</dd>
            <dt>Throttle rate</dt>
            <dd>{formatPercent(state.data.metrics?.throttleRatePercent)}</dd>
          </dl>

          <h3>Dependencies ({state.data.dependencies.length})</h3>
          {state.data.dependencies.length === 0 ? (
            <p>No dependencies discovered.</p>
          ) : (
            <ul className="function-insight-panel__list">
              {state.data.dependencies.map((dep) => (
                <li key={`${dep.targetId}-${dep.direction}`}>
                  <strong>{dep.targetType}</strong> — {dep.targetId} (
                  {dep.direction === 'INBOUND_TRIGGER' ? 'inbound trigger' : 'outbound call'})
                </li>
              ))}
            </ul>
          )}

          <h3>Recommendations</h3>
          {!state.data.aiAnalysis || state.data.aiAnalysis.recommendations.length === 0 ? (
            <p>No recommendations available.</p>
          ) : (
            <ul className="function-insight-panel__list">
              {state.data.aiAnalysis.recommendations.map((rec) => (
                <li key={rec.title}>
                  <RiskBadge tier={rec.severity} /> <strong>{rec.title}</strong> — {rec.description}
                </li>
              ))}
            </ul>
          )}

          <Link to={functionDetailPath(analysisId, functionArn)}>View full function detail →</Link>
        </>
      )}
    </aside>
  );
}
