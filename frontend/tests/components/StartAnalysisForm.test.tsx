import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { parseRegions, regionFromApiUrl, StartAnalysisForm } from '../../src/components/StartAnalysisForm';
import { AnalysisSummary } from '../../src/models/analysis.model';

// The spy returns values (an Error to simulate a failed request) and the
// wrapper does the throwing: Vitest fails a test when a vi.fn() itself
// rejects, even if the component catches the rejection.
const startAnalysis = vi.fn();
vi.mock('../../src/services/analysis.service', () => ({
  startAnalysis: async (...args: unknown[]) => {
    const result = await startAnalysis(...args);
    if (result instanceof Error) throw result;
    return result;
  },
}));

const PENDING: AnalysisSummary = {
  analysisId: 'a-1',
  accountId: '111122223333',
  regions: ['us-east-1'],
  status: 'PENDING',
  totalFunctions: 0,
  completedCount: 0,
  failedCount: 0,
  createdAt: '2026-12-28T00:00:00.000Z',
  updatedAt: '2026-12-28T00:00:00.000Z',
};

describe('helpers', () => {
  it('reads the region from an API Gateway URL', () => {
    expect(regionFromApiUrl('https://abc.execute-api.eu-west-2.amazonaws.com/dev')).toBe('eu-west-2');
    expect(regionFromApiUrl('http://127.0.0.1:3000')).toBeUndefined();
  });

  it('splits regions on commas and spaces, dropping blanks and duplicates', () => {
    expect(parseRegions(' us-east-1, eu-west-1  us-east-1,,')).toEqual(['us-east-1', 'eu-west-1']);
  });
});

describe('StartAnalysisForm', () => {
  beforeEach(() => startAnalysis.mockReset());

  it('starts a real-account analysis with the entered account, regions and options', async () => {
    startAnalysis.mockResolvedValue(PENDING);
    const onStarted = vi.fn();
    render(<StartAnalysisForm defaultAccountId="111122223333" onStarted={onStarted} />);

    fireEvent.change(screen.getByLabelText(/Regions/), { target: { value: 'us-east-1, eu-west-1' } });
    fireEvent.change(screen.getByLabelText(/name prefix/), { target: { value: 'payments-' } });
    fireEvent.click(screen.getByRole('button', { name: 'Run analysis' }));

    await waitFor(() => expect(onStarted).toHaveBeenCalledWith(PENDING));
    expect(startAnalysis).toHaveBeenCalledWith({
      accountId: '111122223333',
      regions: ['us-east-1', 'eu-west-1'],
      scope: { namePrefix: 'payments-' },
      options: { lookbackDays: 14 },
    });
  });

  it('sends only the demo flag in demo mode', async () => {
    startAnalysis.mockResolvedValue({ ...PENDING, accountId: '123456789012' });
    render(<StartAnalysisForm defaultAccountId="" onStarted={vi.fn()} />);

    fireEvent.click(screen.getByLabelText(/Demo mode/));
    fireEvent.click(screen.getByRole('button', { name: 'Run analysis' }));

    await waitFor(() => expect(startAnalysis).toHaveBeenCalledWith({ options: { demo: true } }));
  });

  it('opts into source-code scanning only when ticked', async () => {
    startAnalysis.mockResolvedValue(PENDING);
    render(<StartAnalysisForm defaultAccountId="111122223333" onStarted={vi.fn()} />);

    fireEvent.click(screen.getByLabelText(/deployment packages/));
    fireEvent.click(screen.getByRole('button', { name: 'Run analysis' }));

    await waitFor(() =>
      expect(startAnalysis.mock.calls[0][0].options).toEqual({ lookbackDays: 14, enableSourceCodeAnalysis: true }),
    );
  });

  it('shows the backend error and stays open', async () => {
    startAnalysis.mockReturnValue(new Error('regions[0] "mars-1" is not a valid AWS region.'));
    const onStarted = vi.fn();
    render(<StartAnalysisForm defaultAccountId="111122223333" onStarted={onStarted} />);

    fireEvent.click(screen.getByRole('button', { name: 'Run analysis' }));

    expect(await screen.findByRole('alert')).toHaveTextContent('not a valid AWS region');
    expect(onStarted).not.toHaveBeenCalled();
  });

  it('requires at least one region outside demo mode', async () => {
    render(<StartAnalysisForm defaultAccountId="111122223333" onStarted={vi.fn()} />);
    fireEvent.change(screen.getByLabelText(/Regions/), { target: { value: ' , ' } });
    fireEvent.click(screen.getByRole('button', { name: 'Run analysis' }));

    expect(await screen.findByRole('alert')).toHaveTextContent('at least one region');
    expect(startAnalysis).not.toHaveBeenCalled();
  });
});
