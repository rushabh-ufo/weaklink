import { useState } from 'react';
import { Link, useNavigate } from 'react-router-dom';
import { BackendStatusBadge } from '../components/BackendStatusBadge';
import { AccountBar } from '../components/AccountBar';
import { SignOutButton } from '../auth/AuthGate';
import { SummaryCards } from '../components/SummaryCards';
import { FunctionsTable } from '../components/FunctionsTable';
import { StartAnalysisForm } from '../components/StartAnalysisForm';
import { AnalysisProgress } from '../components/AnalysisProgress';
import { AnalysisSummary, isTerminalStatus } from '../models/analysis.model';
import { useAnalysisProgress } from '../hooks/useAnalysisProgress';
import { useAccount } from '../hooks/useAccount';
import { useLatestAnalysis } from '../hooks/useLatestAnalysis';
import { useFunctions } from '../hooks/useFunctions';
import { functionDetailPath, graphPath } from '../utils/routes';

export function DashboardPage() {
  const [accountId, setAccountId] = useAccount();
  const navigate = useNavigate();

  const [showForm, setShowForm] = useState(false);
  // The analysis just started from the form. Shown directly from the POST
  // response, because the "latest analysis" lookup reads a DynamoDB index
  // that can take a moment to include a brand-new job.
  const [started, setStarted] = useState<AnalysisSummary>();

  const analysisState = useLatestAnalysis(accountId);
  const latest = started?.accountId === accountId ? started : analysisState.status === 'ok' ? analysisState.data : undefined;
  const analysis = useAnalysisProgress(latest);
  const finished = analysis !== undefined && isTerminalStatus(analysis.status);
  // Functions load once the analysis finishes; mid-run the list is incomplete.
  const functionsState = useFunctions(finished ? analysis.analysisId : undefined);

  function handleStarted(next: AnalysisSummary) {
    setShowForm(false);
    setStarted(next);
    setAccountId(next.accountId);
  }

  return (
    <main className="dashboard">
      <header className="dashboard__header">
        <h1>Weaklink</h1>
        <div className="dashboard__header-actions">
          <BackendStatusBadge />
          {!showForm && (
            <button type="button" onClick={() => setShowForm(true)}>
              New analysis
            </button>
          )}
          <SignOutButton />
        </div>
      </header>

      {showForm && (
        <StartAnalysisForm defaultAccountId={accountId} onStarted={handleStarted} onCancel={() => setShowForm(false)} />
      )}

      {/* keyed so its input follows accountId when an analysis switches it (e.g. demo mode) */}
      <AccountBar key={accountId} value={accountId} onSubmit={setAccountId} />

      {!accountId ? (
        <p className="dashboard__hint">Enter an AWS account ID above to load its latest analysis.</p>
      ) : !latest && analysisState.status === 'loading' ? (
        <p className="dashboard__hint">Loading latest analysis…</p>
      ) : !latest && analysisState.status === 'error' ? (
        <p className="dashboard__error">Failed to load analyses: {analysisState.message}</p>
      ) : !analysis ? (
        <p className="dashboard__hint">
          No analysis has been run yet for account {accountId}.{' '}
          {!showForm && (
            <button type="button" className="link-button" onClick={() => setShowForm(true)}>
              Run the first one
            </button>
          )}
        </p>
      ) : (
        <>
          <section className="dashboard__analysis-meta">
            <span>
              Analysis <code>{analysis.analysisId}</code>
            </span>
            <span className={`status-tag status-tag--${analysis.status.toLowerCase()}`}>{analysis.status}</span>
            <span>Regions: {analysis.regions.join(', ')}</span>
            <span>Updated {new Date(analysis.updatedAt).toLocaleString()}</span>
            {finished && <Link to={graphPath(analysis.analysisId)}>View dependency graph →</Link>}
          </section>

          {!finished && <AnalysisProgress analysis={analysis} />}
          {analysis.status === 'FAILED' && (
            <p className="dashboard__error">
              The analysis failed. Check the <code>weaklink-run-analysis-worker</code> logs in CloudWatch, then try again.
            </p>
          )}
          {functionsState.status === 'loading' && <p className="dashboard__hint">Loading functions…</p>}
          {functionsState.status === 'error' && <p className="dashboard__error">Failed to load functions: {functionsState.message}</p>}
          {functionsState.status === 'ok' && (
            <>
              <SummaryCards functions={functionsState.data} />
              <FunctionsTable
                functions={functionsState.data}
                onSelectFunction={(functionArn) => navigate(functionDetailPath(analysis.analysisId, functionArn))}
              />
            </>
          )}
        </>
      )}
    </main>
  );
}
