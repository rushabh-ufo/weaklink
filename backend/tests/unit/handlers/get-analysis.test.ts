import type { APIGatewayProxyEvent } from 'aws-lambda';
import { AnalysisJob } from '../../../src/models/analysis.model';

const getAnalysisJob = jest.fn();
jest.mock('../../../src/repositories/analysis.repository', () => ({
  AnalysisRepository: jest.fn().mockImplementation(() => ({ getAnalysisJob })),
}));

import { handler } from '../../../src/handlers/get-analysis';

function buildEvent(analysisId: string | undefined, query: Record<string, string> | null): APIGatewayProxyEvent {
  return {
    httpMethod: 'GET',
    path: `/analysis/${analysisId}`,
    headers: {},
    queryStringParameters: query,
    pathParameters: analysisId ? { analysisId } : null,
    body: null,
    isBase64Encoded: false,
  } as unknown as APIGatewayProxyEvent;
}

function job(overrides: Partial<AnalysisJob> = {}): AnalysisJob {
  return {
    analysisId: 'analysis-1',
    accountId: '123456789012',
    regions: ['us-east-1', 'us-west-2'],
    status: 'COMPLETED',
    totalFunctions: 5,
    completedCount: 5,
    failedCount: 0,
    createdAt: '2026-01-01T00:00:00.000Z',
    updatedAt: '2026-01-01T01:00:00.000Z',
    ...overrides,
  };
}

describe('get-analysis handler', () => {
  beforeEach(() => getAnalysisJob.mockReset());

  it('400s when analysisId or accountId is missing', async () => {
    expect((await handler(buildEvent(undefined, { accountId: '123456789012' }))).statusCode).toBe(400);
    expect((await handler(buildEvent('analysis-1', null))).statusCode).toBe(400);
  });

  it('looks the job up by (accountId, analysisId) only — no region query param needed', async () => {
    getAnalysisJob.mockResolvedValue(job());

    const response = await handler(buildEvent('analysis-1', { accountId: '123456789012' }));

    expect(getAnalysisJob).toHaveBeenCalledWith('123456789012', 'analysis-1');
    expect(response.statusCode).toBe(200);
    const body = JSON.parse(response.body);
    expect(body.regions).toEqual(['us-east-1', 'us-west-2']);
  });

  it('404s when the job does not exist', async () => {
    getAnalysisJob.mockResolvedValue(undefined);

    const response = await handler(buildEvent('missing', { accountId: '123456789012' }));

    expect(response.statusCode).toBe(404);
  });

  it('surfaces a repository failure as a 500', async () => {
    getAnalysisJob.mockRejectedValue(new Error('DynamoDB unavailable'));

    const response = await handler(buildEvent('analysis-1', { accountId: '123456789012' }));

    expect(response.statusCode).toBe(500);
  });
});
