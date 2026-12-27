import { render, screen } from '@testing-library/react';
import { MemoryRouter, Route, Routes } from 'react-router-dom';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { FunctionDetailPage } from '../../src/pages/FunctionDetailPage';
import { FunctionDetail } from '../../src/models/function.model';
import { functionDetailPath } from '../../src/utils/routes';

const getFunctionDetails = vi.fn();
vi.mock('../../src/services/analysis.service', () => ({
  getFunctionDetails: (...args: unknown[]) => getFunctionDetails(...args),
}));

const DETAIL: FunctionDetail = {
  analysisId: 'analysis-1',
  functionArn: 'arn:aws:lambda:us-east-1:123456789012:function:checkout-fn',
  functionName: 'checkout-fn',
  analysisStatus: 'COMPLETE',
  config: { runtime: 'nodejs22.x', memorySizeMb: 256, timeoutSeconds: 10, architectures: ['arm64'], packageType: 'Zip' },
  dependencies: [
    { targetType: 'SQS', targetId: 'arn:aws:sqs:us-east-1:123456789012:orders', direction: 'INBOUND_TRIGGER', confidence: 'HIGH', discoveryMethods: ['EVENT_SOURCE_MAPPING'] },
  ],
  metrics: {
    status: 'OK',
    hasInvocations: true,
    invocations: 1000,
    errors: 25,
    throttles: 0,
    errorRatePercent: 2.5,
    throttleRatePercent: 0,
    durationAvgMs: 120,
    durationP95Ms: 300,
    concurrentExecutionsMax: 4,
  },
  risk: {
    overallRiskScore: 78,
    riskLevel: 'HIGH',
    scoringModelVersion: '1.0.0',
    factorBreakdown: [{ factor: 'ERROR_RATE', rawValue: 2.5, maxContribution: 10, weightedContribution: 6, explanation: 'Elevated error rate' }],
    resilienceMechanisms: { implementedControls: [], missingControls: [{ category: 'LAMBDA_DLQ', label: 'No dead-letter queue configured', scope: 'arn' }] },
  },
  aiAnalysis: {
    summary: 'This function is at elevated risk due to its error rate and lack of a DLQ.',
    failureScenarios: [{ title: 'Message loss', description: 'Failed messages are dropped without a DLQ.' }],
    recommendations: [
      { title: 'Add a dead-letter queue', description: 'Configure a DLQ.', severity: 'HIGH', affectedDependency: 'arn', suggestedAWSService: 'AWS_LAMBDA_DEAD_LETTER_QUEUE', reason: 'No DLQ found.' },
    ],
    narrativeSource: 'template',
  },
};

beforeEach(() => {
  getFunctionDetails.mockReset();
});

describe('FunctionDetailPage', () => {
  it('loads and renders the function detail for the ids in the URL', async () => {
    getFunctionDetails.mockResolvedValue(DETAIL);
    const path = functionDetailPath('analysis-1', DETAIL.functionArn);

    render(
      <MemoryRouter initialEntries={[path]}>
        <Routes>
          <Route path="/analysis/:analysisId/functions/:functionArn" element={<FunctionDetailPage />} />
        </Routes>
      </MemoryRouter>,
    );

    expect(await screen.findByRole('heading', { name: 'checkout-fn' })).toBeInTheDocument();
    expect(getFunctionDetails).toHaveBeenCalledWith('analysis-1', DETAIL.functionArn);
    expect(screen.getByText('No dead-letter queue configured')).toBeInTheDocument();
    expect(screen.getByText(/Add a dead-letter queue/)).toBeInTheDocument();
  });

  it('shows the error reason for a FAILED function without a risk section', async () => {
    getFunctionDetails.mockResolvedValue({
      analysisId: 'analysis-1',
      functionArn: 'arn:x',
      functionName: 'broken-fn',
      analysisStatus: 'FAILED',
      errorReason: 'Timed out fetching configuration',
      config: { runtime: 'nodejs22.x', memorySizeMb: 128, timeoutSeconds: 5, architectures: ['x86_64'], packageType: 'Zip' },
      dependencies: [],
    } satisfies FunctionDetail);

    render(
      <MemoryRouter initialEntries={[functionDetailPath('analysis-1', 'arn:x')]}>
        <Routes>
          <Route path="/analysis/:analysisId/functions/:functionArn" element={<FunctionDetailPage />} />
        </Routes>
      </MemoryRouter>,
    );

    expect(await screen.findByText('Timed out fetching configuration')).toBeInTheDocument();
    expect(screen.queryByText('Risk score')).not.toBeInTheDocument();
  });
});
