import { Link, useNavigate } from 'react-router-dom';
import { BackendStatusBadge } from '../components/BackendStatusBadge';
import { AccountBar } from '../components/AccountBar';
import { SignOutButton } from '../auth/AuthGate';
import { SummaryCards } from '../components/SummaryCards';
import { FunctionsTable } from '../components/FunctionsTable';
import { useAccount } from '../hooks/useAccount';
import { useLatestAnalysis } from '../hooks/useLatestAnalysis';
import { useFunctions } from '../hooks/useFunctions';
import { functionDetailPath, graphPath } from '../utils/routes';

export function DashboardPage() {
  const [accountId, setAccountId] = useAccount();
  const navigate = useNavigate();

  const analysisState = useLatestAnalysis(accountId);
  const analysisId = analysisState.status === 'ok' ? analysisState.data?.analysisId : undefined;
  const functionsState = useFunctions(analysisId);

  return (
    <main className="dashboard">
      <header className="dashboard__header">
        <h1>Weaklink</h1>
        <div className="dashboard__header-actions">
          <BackendStatusBadge />
          <SignOutButton />
        </div>
      </header>

      <AccountBar value={accountId} onSubmit={setAccountId} />

      {!accountId ? (
        <p className="dashboard__hint">Enter an AWS account ID above to load its latest analysis.</p>
      ) : analysisState.status === 'loading' ? (
        <p className="dashboard__hint">Loading latest analysis…</p>
      ) : analysisState.status === 'error' ? (
        <p className="dashboard__error">Failed to load analyses: {analysisState.message}</p>
      ) : analysisState.status === 'ok' && !analysisState.data ? (
        <p className="dashboard__hint">
          No analysis has been run yet for account {accountId}. Start one with <code>POST /analysis</code>.
        </p>
      ) : analysisState.status === 'ok' ? (
        <>
          <section className="dashboard__analysis-meta">
            <span>
              Analysis <code>{analysisState.data!.analysisId}</code>
            </span>
            <span className={`status-tag status-tag--${analysisState.data!.status.toLowerCase()}`}>{analysisState.data!.status}</span>
            <span>Regions: {analysisState.data!.regions.join(', ')}</span>
            <span>Updated {new Date(analysisState.data!.updatedAt).toLocaleString()}</span>
            <Link to={graphPath(analysisState.data!.analysisId)}>View dependency graph →</Link>
          </section>

          {functionsState.status === 'loading' && <p className="dashboard__hint">Loading functions…</p>}
          {functionsState.status === 'error' && <p className="dashboard__error">Failed to load functions: {functionsState.message}</p>}
          {functionsState.status === 'ok' && (
            <>
              <SummaryCards functions={functionsState.data} />
              <FunctionsTable
                functions={functionsState.data}
                onSelectFunction={(functionArn) => navigate(functionDetailPath(analysisState.data!.analysisId, functionArn))}
              />
            </>
          )}
        </>
      ) : null}
    </main>
  );
}
