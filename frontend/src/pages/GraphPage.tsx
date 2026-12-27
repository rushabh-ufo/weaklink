import { useState } from 'react';
import { Link, useParams } from 'react-router-dom';
import { useDependencyGraph } from '../hooks/useDependencyGraph';
import { GraphView } from '../components/graph/GraphView';
import { FunctionInsightPanel } from '../components/graph/FunctionInsightPanel';

export function GraphPage() {
  const { analysisId } = useParams<{ analysisId: string }>();
  const state = useDependencyGraph(analysisId);
  const [selectedFunctionArn, setSelectedFunctionArn] = useState<string>();

  return (
    <main className="graph-page">
      <p>
        <Link to="/">← Back to dashboard</Link>
      </p>
      <h1>Dependency graph</h1>

      {state.status === 'loading' && <p className="dashboard__hint">Loading dependency graph…</p>}
      {state.status === 'error' && <p className="dashboard__error">Failed to load dependency graph: {state.message}</p>}

      {state.status === 'ok' && state.data.nodes.length === 0 && (
        <p className="dashboard__hint">This analysis has no dependency graph yet (it may still be running).</p>
      )}

      {state.status === 'ok' && state.data.nodes.length > 0 && (
        <div className="graph-page__layout">
          <GraphView graph={state.data} selectedFunctionArn={selectedFunctionArn} onSelectLambda={setSelectedFunctionArn} />
          {selectedFunctionArn && analysisId && (
            <FunctionInsightPanel
              analysisId={analysisId}
              functionArn={selectedFunctionArn}
              onClose={() => setSelectedFunctionArn(undefined)}
            />
          )}
        </div>
      )}
    </main>
  );
}
