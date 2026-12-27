import { recordMetric } from '../../../src/utils/metrics';

describe('recordMetric', () => {
  let logSpy: jest.SpyInstance;

  beforeEach(() => {
    logSpy = jest.spyOn(console, 'log').mockImplementation(() => undefined);
  });

  afterEach(() => {
    logSpy.mockRestore();
  });

  interface EmfEntry {
    _aws: { CloudWatchMetrics: Array<{ Namespace: string; Dimensions: string[][]; Metrics: Array<{ Name: string; Unit: string }> }> };
    [key: string]: unknown;
  }

  function loggedEntry(): EmfEntry {
    expect(logSpy).toHaveBeenCalledTimes(1);
    return JSON.parse(logSpy.mock.calls[0][0] as string);
  }

  it('writes a valid CloudWatch Embedded Metric Format entry', () => {
    recordMetric('AnalysisStarted', 1, 'Count');

    const entry = loggedEntry();
    expect(entry._aws).toMatchObject({
      CloudWatchMetrics: [
        {
          Namespace: 'Weaklink',
          Metrics: [{ Name: 'AnalysisStarted', Unit: 'Count' }],
        },
      ],
    });
    expect(entry.AnalysisStarted).toBe(1);
  });

  it('looks like every other structured log line (level/message/timestamp)', () => {
    recordMetric('AnalysisStarted', 1, 'Count');

    const entry = loggedEntry();
    expect(entry.level).toBe('INFO');
    expect(entry.message).toBe('AnalysisStarted');
    expect(typeof entry.timestamp).toBe('string');
  });

  it('always includes Stage as a dimension, merging in any caller-supplied dimensions', () => {
    recordMetric('AWSAPIErrors', 1, 'Count', { dimensions: { Region: 'us-east-1', Source: 'LambdaDiscovery' } });

    const entry = loggedEntry();
    expect(entry._aws.CloudWatchMetrics[0].Dimensions).toEqual([['Stage', 'Region', 'Source']]);
    expect(entry.Region).toBe('us-east-1');
    expect(entry.Source).toBe('LambdaDiscovery');
    expect(typeof entry.Stage).toBe('string');
  });

  it('includes context fields in the log line without listing them as metric dimensions', () => {
    recordMetric('AnalysisStarted', 1, 'Count', {
      context: { analysisId: 'analysis-1', accountId: '123456789012', regions: ['us-east-1'] },
    });

    const entry = loggedEntry();
    expect(entry.analysisId).toBe('analysis-1');
    expect(entry.accountId).toBe('123456789012');
    expect(entry.regions).toEqual(['us-east-1']);
    // Only Stage is a dimension — none of the context fields leaked into CloudWatchMetrics.Dimensions.
    expect(entry._aws.CloudWatchMetrics[0].Dimensions).toEqual([['Stage']]);
  });

  it('supports a Milliseconds unit for duration metrics', () => {
    recordMetric('AnalysisDuration', 4521, 'Milliseconds');

    const entry = loggedEntry();
    expect(entry._aws.CloudWatchMetrics[0].Metrics).toEqual([{ Name: 'AnalysisDuration', Unit: 'Milliseconds' }]);
    expect(entry.AnalysisDuration).toBe(4521);
  });
});
