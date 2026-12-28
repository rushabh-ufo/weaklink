import { AnalysisSummary } from '../models/analysis.model';

/** Progress of a PENDING or RUNNING analysis. The dashboard polls it until it finishes. */
export function AnalysisProgress({ analysis }: { analysis: AnalysisSummary }) {
  const { status, totalFunctions, completedCount, failedCount } = analysis;
  const done = completedCount + failedCount;
  const known = status === 'RUNNING' && totalFunctions > 0;

  return (
    <section className="analysis-progress" aria-live="polite">
      <p>
        {status === 'PENDING'
          ? 'Analysis queued, starting…'
          : known
            ? `Analyzing functions: ${done} of ${totalFunctions} done${failedCount ? ` (${failedCount} failed)` : ''}`
            : 'Discovering Lambda functions…'}
      </p>
      <progress
        max={known ? totalFunctions : undefined}
        value={known ? done : undefined}
        aria-label="Analysis progress"
      />
      <p className="analysis-progress__hint">
        This page updates on its own. Large accounts can take several minutes.
      </p>
    </section>
  );
}
