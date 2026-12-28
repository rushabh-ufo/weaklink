import { FormEvent, useState } from 'react';
import { appConfig } from '../config/app-config';
import { AnalysisSummary, StartAnalysisRequest } from '../models/analysis.model';
import { startAnalysis } from '../services/analysis.service';

/** The region in the API Gateway URL (`…execute-api.<region>.amazonaws.com`), i.e. where the stack runs. */
export function regionFromApiUrl(url: string): string | undefined {
  return /\.execute-api\.([a-z0-9-]+)\.amazonaws\.com/.exec(url)?.[1];
}

export function parseRegions(text: string): string[] {
  return Array.from(new Set(text.split(/[\s,]+/).map((r) => r.trim()).filter(Boolean)));
}

interface Props {
  defaultAccountId: string;
  onStarted: (analysis: AnalysisSummary) => void;
  onCancel?: () => void;
}

export function StartAnalysisForm({ defaultAccountId, onStarted, onCancel }: Props) {
  const [accountId, setAccountId] = useState(defaultAccountId);
  const [regionsText, setRegionsText] = useState(regionFromApiUrl(appConfig.apiBaseUrl) ?? 'us-east-1');
  const [namePrefix, setNamePrefix] = useState('');
  const [lookbackDays, setLookbackDays] = useState(14);
  const [demo, setDemo] = useState(false);
  const [sourceCode, setSourceCode] = useState(false);
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(null);

  async function handleSubmit(event: FormEvent) {
    event.preventDefault();
    const regions = parseRegions(regionsText);
    if (!demo && regions.length === 0) {
      setError('Enter at least one region.');
      return;
    }
    // Demo mode ignores the account and regions; the backend fills in its demo identity.
    const request: StartAnalysisRequest = demo
      ? { options: { demo: true } }
      : {
          accountId: accountId.trim(),
          regions,
          ...(namePrefix.trim() ? { scope: { namePrefix: namePrefix.trim() } } : {}),
          options: { lookbackDays, ...(sourceCode ? { enableSourceCodeAnalysis: true } : {}) },
        };

    setSubmitting(true);
    setError(null);
    try {
      onStarted(await startAnalysis(request));
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Could not start the analysis');
    } finally {
      setSubmitting(false);
    }
  }

  return (
    <form className="start-analysis" onSubmit={handleSubmit} aria-label="Start analysis">
      <h2>New analysis</h2>

      <label className="start-analysis__check">
        <input type="checkbox" checked={demo} onChange={(e) => setDemo(e.target.checked)} />
        <span>
          Demo mode: analyze a built-in sample of 10 functions instead of a real account
        </span>
      </label>

      <fieldset className="start-analysis__fields" disabled={demo}>
        <label className="account-region-bar__field">
          <span>AWS Account ID</span>
          <input
            value={accountId}
            onChange={(e) => setAccountId(e.target.value)}
            placeholder="123456789012"
            pattern="\d{12}"
            maxLength={12}
            required={!demo}
          />
        </label>
        <label className="account-region-bar__field">
          <span>Regions (comma-separated)</span>
          <input value={regionsText} onChange={(e) => setRegionsText(e.target.value)} placeholder="us-east-1, eu-west-1" />
        </label>
        <label className="account-region-bar__field">
          <span>Function name prefix (optional)</span>
          <input value={namePrefix} onChange={(e) => setNamePrefix(e.target.value)} placeholder="payments-" />
        </label>
        <label className="account-region-bar__field">
          <span>Metrics lookback (days)</span>
          <input
            type="number"
            min={1}
            max={90}
            value={lookbackDays}
            onChange={(e) => setLookbackDays(Number(e.target.value))}
          />
        </label>
        <label className="start-analysis__check">
          <input type="checkbox" checked={sourceCode} onChange={(e) => setSourceCode(e.target.checked)} />
          <span>Also scan deployment packages for AWS SDK calls (slower)</span>
        </label>
      </fieldset>

      {!demo && (
        <p className="start-analysis__note">
          This deployment can only analyze the AWS account it's deployed in, so enter that account's ID. Other
          accounts aren't supported yet.
        </p>
      )}

      {error && (
        <p className="dashboard__error" role="alert">
          {error}
        </p>
      )}

      <div className="start-analysis__actions">
        <button type="submit" disabled={submitting}>
          {submitting ? 'Starting…' : 'Run analysis'}
        </button>
        {onCancel && (
          <button type="button" className="link-button" onClick={onCancel}>
            Cancel
          </button>
        )}
      </div>
    </form>
  );
}
