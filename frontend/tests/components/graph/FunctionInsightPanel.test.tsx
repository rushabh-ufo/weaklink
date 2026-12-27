import { fireEvent, render, screen } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { FunctionInsightPanel } from '../../../src/components/graph/FunctionInsightPanel';
import { FunctionDetail } from '../../../src/models/function.model';

const getFunctionDetails = vi.fn();
vi.mock('../../../src/services/analysis.service', () => ({
  getFunctionDetails: (...args: unknown[]) => getFunctionDetails(...args),
}));

const DETAIL: FunctionDetail = {
  analysisId: 'analysis-1',
  functionArn: 'arn:a',
  functionName: 'checkout-fn',
  analysisStatus: 'COMPLETE',
  config: { runtime: 'nodejs22.x', memorySizeMb: 256, timeoutSeconds: 10, architectures: ['arm64'], packageType: 'Zip' },
  dependencies: [{ targetType: 'SQS', targetId: 'arn:sqs:q', direction: 'OUTBOUND_CALL', confidence: 'HIGH', discoveryMethods: ['IAM_PERMISSION'] }],
  metrics: {
    status: 'OK',
    hasInvocations: true,
    invocations: 500,
    errors: 10,
    throttles: 0,
    errorRatePercent: 2,
    throttleRatePercent: 0,
    durationAvgMs: 100,
    durationP95Ms: 200,
    concurrentExecutionsMax: 2,
  },
  risk: {
    overallRiskScore: 65,
    riskLevel: 'HIGH',
    scoringModelVersion: '1.0.0',
    factorBreakdown: [],
    resilienceMechanisms: { implementedControls: [], missingControls: [] },
  },
  aiAnalysis: {
    summary: 'Elevated risk.',
    failureScenarios: [],
    recommendations: [
      { title: 'Add retries', description: 'Add retry/backoff.', severity: 'HIGH', affectedDependency: 'arn:sqs:q', suggestedAWSService: 'AWS_SDK_RETRY_CONFIGURATION', reason: 'No retry configured.' },
    ],
    narrativeSource: 'template',
  },
};

beforeEach(() => {
  getFunctionDetails.mockReset();
});

describe('FunctionInsightPanel', () => {
  it('fetches and renders risk score, error rate, dependencies, and recommendations for the given function', async () => {
    getFunctionDetails.mockResolvedValue(DETAIL);

    render(
      <MemoryRouter>
        <FunctionInsightPanel analysisId="analysis-1" functionArn="arn:a" onClose={vi.fn()} />
      </MemoryRouter>,
    );

    expect(getFunctionDetails).toHaveBeenCalledWith('analysis-1', 'arn:a');
    expect(await screen.findByText('checkout-fn')).toBeInTheDocument();
    expect(screen.getByText('65 / 100')).toBeInTheDocument();
    expect(screen.getByText('2.00%')).toBeInTheDocument();
    expect(screen.getByText(/arn:sqs:q/)).toBeInTheDocument();
    expect(screen.getByText(/Add retries/)).toBeInTheDocument();
  });

  it('calls onClose when the close button is clicked', async () => {
    getFunctionDetails.mockResolvedValue(DETAIL);
    const onClose = vi.fn();

    render(
      <MemoryRouter>
        <FunctionInsightPanel analysisId="analysis-1" functionArn="arn:a" onClose={onClose} />
      </MemoryRouter>,
    );

    fireEvent.click(screen.getByRole('button', { name: 'Close' }));
    expect(onClose).toHaveBeenCalled();
  });
});
