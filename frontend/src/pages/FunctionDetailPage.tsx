import { Link, useNavigate, useParams } from 'react-router-dom';
import { useFunctionDetail } from '../hooks/useFunctionDetail';
import { RiskBadge } from '../components/RiskBadge';
import { GraphView } from '../components/graph/GraphView';
import { formatPercent, formatScore } from '../utils/format';
import { contributionPercent, sortByContribution, topRiskFactors } from '../utils/risk-explain';
import { buildLocalGraph } from '../utils/build-local-graph';
import { functionDetailPath } from '../utils/routes';

export function FunctionDetailPage() {
  const { analysisId, functionArn: encodedFunctionArn } = useParams<{ analysisId: string; functionArn: string }>();
  const functionArn = encodedFunctionArn ? decodeURIComponent(encodedFunctionArn) : undefined;
  const state = useFunctionDetail(analysisId, functionArn);
  const navigate = useNavigate();

  function handleSelectGraphNode(clickedFunctionArn: string) {
    if (!analysisId || clickedFunctionArn === functionArn) return; // already viewing this function
    navigate(functionDetailPath(analysisId, clickedFunctionArn));
  }

  return (
    <main className="function-detail">
      <p>
        <Link to="/">← Back to dashboard</Link>
      </p>

      {state.status === 'loading' && <p className="dashboard__hint">Loading function detail…</p>}
      {state.status === 'error' && <p className="dashboard__error">Failed to load function detail: {state.message}</p>}

      {state.status === 'ok' && (
        <>
          <header className="function-detail__header">
            <h1>{state.data.functionName}</h1>
            <code className="function-detail__arn">{state.data.functionArn}</code>
            <div className="function-detail__badges">
              <span className={`status-tag status-tag--${state.data.analysisStatus.toLowerCase()}`}>{state.data.analysisStatus}</span>
              {state.data.risk && <RiskBadge tier={state.data.risk.riskLevel} />}
            </div>
          </header>

          {state.data.errorReason && <p className="dashboard__error">{state.data.errorReason}</p>}

          <section className="function-detail__section">
            <h2>Configuration</h2>
            <dl className="kv-grid">
              <dt>Runtime</dt>
              <dd>{state.data.config.runtime}</dd>
              <dt>Memory</dt>
              <dd>{state.data.config.memorySizeMb} MB</dd>
              <dt>Timeout</dt>
              <dd>{state.data.config.timeoutSeconds}s</dd>
              <dt>Architecture</dt>
              <dd>{state.data.config.architectures.join(', ')}</dd>
              <dt>Package type</dt>
              <dd>{state.data.config.packageType}</dd>
              {state.data.config.handler && (
                <>
                  <dt>Handler</dt>
                  <dd>{state.data.config.handler}</dd>
                </>
              )}
              {state.data.config.reservedConcurrency !== undefined && (
                <>
                  <dt>Reserved concurrency</dt>
                  <dd>{state.data.config.reservedConcurrency}</dd>
                </>
              )}
            </dl>
          </section>

          {state.data.risk && (
            <section className="function-detail__section">
              <h2>Risk score</h2>
              <p className="function-detail__risk-score">
                {formatScore(state.data.risk.overallRiskScore)} / 100 — <RiskBadge tier={state.data.risk.riskLevel} /> (model{' '}
                {state.data.risk.scoringModelVersion})
              </p>

              {topRiskFactors(state.data.risk.factorBreakdown).length > 0 && (
                <p className="function-detail__why">
                  <strong>Why this score:</strong>{' '}
                  {topRiskFactors(state.data.risk.factorBreakdown)
                    .map((f) => f.explanation)
                    .join(' ')}
                </p>
              )}

              <h3>Risk-factor breakdown</h3>
              <table className="detail-table">
                <thead>
                  <tr>
                    <th>Factor</th>
                    <th>Value</th>
                    <th>Contribution</th>
                    <th>Explanation</th>
                  </tr>
                </thead>
                <tbody>
                  {sortByContribution(state.data.risk.factorBreakdown).map((factor) => (
                    <tr key={factor.factor}>
                      <td>{factor.factor}</td>
                      <td>{String(factor.rawValue)}</td>
                      <td>
                        <div className="factor-bar" title={`${factor.weightedContribution} / ${factor.maxContribution}`}>
                          <div className="factor-bar__fill" style={{ width: `${contributionPercent(factor)}%` }} />
                          <span className="factor-bar__label">
                            {factor.weightedContribution} / {factor.maxContribution}
                          </span>
                        </div>
                      </td>
                      <td>{factor.explanation}</td>
                    </tr>
                  ))}
                </tbody>
              </table>

              <div className="function-detail__resilience">
                <div>
                  <h3>Detected resilience mechanisms</h3>
                  {state.data.risk.resilienceMechanisms.implementedControls.length === 0 ? (
                    <p>None detected.</p>
                  ) : (
                    <ul>
                      {state.data.risk.resilienceMechanisms.implementedControls.map((control) => (
                        <li key={control.category}>{control.label}</li>
                      ))}
                    </ul>
                  )}
                </div>
                <div>
                  <h3>Missing resilience mechanisms</h3>
                  {state.data.risk.resilienceMechanisms.missingControls.length === 0 ? (
                    <p>None — every applicable control is in place.</p>
                  ) : (
                    <ul>
                      {state.data.risk.resilienceMechanisms.missingControls.map((control) => (
                        <li key={control.category}>{control.label}</li>
                      ))}
                    </ul>
                  )}
                </div>
              </div>
            </section>
          )}

          {state.data.metrics && (
            <section className="function-detail__section">
              <h2>Metrics</h2>
              <dl className="kv-grid">
                <dt>Invocations</dt>
                <dd>{state.data.metrics.invocations}</dd>
                <dt>Error rate</dt>
                <dd>{formatPercent(state.data.metrics.errorRatePercent)}</dd>
                <dt>Throttle rate</dt>
                <dd>{formatPercent(state.data.metrics.throttleRatePercent)}</dd>
                <dt>Avg duration</dt>
                <dd>{state.data.metrics.durationAvgMs === null ? '—' : `${state.data.metrics.durationAvgMs.toFixed(0)} ms`}</dd>
                <dt>p95 duration</dt>
                <dd>{state.data.metrics.durationP95Ms === null ? '—' : `${state.data.metrics.durationP95Ms.toFixed(0)} ms`}</dd>
              </dl>
            </section>
          )}

          <section className="function-detail__section">
            <h2>Dependencies ({state.data.dependencies.length})</h2>
            {state.data.dependencies.length === 0 ? (
              <p>No dependencies discovered.</p>
            ) : (
              <table className="detail-table">
                <thead>
                  <tr>
                    <th>Target</th>
                    <th>Type</th>
                    <th>Direction</th>
                    <th>Confidence</th>
                  </tr>
                </thead>
                <tbody>
                  {state.data.dependencies.map((dep) => (
                    <tr key={`${dep.targetId}-${dep.direction}`}>
                      <td>{dep.targetId}</td>
                      <td>{dep.targetType}</td>
                      <td>{dep.direction === 'INBOUND_TRIGGER' ? 'Inbound trigger' : 'Outbound call'}</td>
                      <td>{dep.confidence}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            )}
          </section>

          <section className="function-detail__section">
            <h2>Dependency graph</h2>
            <GraphView
              graph={buildLocalGraph(state.data)}
              selectedFunctionArn={state.data.functionArn}
              onSelectLambda={handleSelectGraphNode}
              height={320}
              showFilter={false}
              showMiniMap={false}
            />
          </section>

          {state.data.aiAnalysis && (
            <section className="function-detail__section">
              <h2>AI risk analysis</h2>
              <p>{state.data.aiAnalysis.summary}</p>

              {state.data.aiAnalysis.failureScenarios.length > 0 && (
                <>
                  <h3>Failure scenarios</h3>
                  <ul>
                    {state.data.aiAnalysis.failureScenarios.map((scenario) => (
                      <li key={scenario.title}>
                        <strong>{scenario.title}</strong> — {scenario.description}
                      </li>
                    ))}
                  </ul>
                </>
              )}

              {state.data.aiAnalysis.recommendations.length > 0 && (
                <>
                  <h3>Recommendations</h3>
                  <ul>
                    {state.data.aiAnalysis.recommendations.map((rec) => (
                      <li key={rec.title}>
                        <RiskBadge tier={rec.severity} /> <strong>{rec.title}</strong> — {rec.description}
                      </li>
                    ))}
                  </ul>
                </>
              )}
            </section>
          )}
        </>
      )}
    </main>
  );
}
