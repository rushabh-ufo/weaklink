import type { APIGatewayProxyEvent } from 'aws-lambda';

const listAnalysisJobs = jest.fn();
jest.mock('../../../src/repositories/analysis.repository', () => ({
  AnalysisRepository: jest.fn().mockImplementation(() => ({ listAnalysisJobs })),
}));

import { handler } from '../../../src/handlers/list-analyses';

function buildEvent(query: Record<string, string> | null): APIGatewayProxyEvent {
  return {
    httpMethod: 'GET',
    path: '/analysis',
    headers: {},
    queryStringParameters: query,
    pathParameters: null,
    body: null,
    isBase64Encoded: false,
  } as unknown as APIGatewayProxyEvent;
}

describe('list-analyses handler', () => {
  beforeEach(() => listAnalysisJobs.mockReset());

  it('400s when accountId is missing', async () => {
    expect((await handler(buildEvent(null))).statusCode).toBe(400);
  });

  it('passes accountId and parses limit/cursor through to the repository', async () => {
    listAnalysisJobs.mockResolvedValue({ items: [], nextCursor: 'abc' });

    const response = await handler(buildEvent({ accountId: '123456789012', limit: '10', cursor: 'xyz' }));

    expect(listAnalysisJobs).toHaveBeenCalledWith('123456789012', { limit: 10, cursor: 'xyz' });
    expect(JSON.parse(response.body)).toEqual({ items: [], nextCursor: 'abc' });
  });

  it('ignores a non-numeric limit rather than passing NaN through', async () => {
    listAnalysisJobs.mockResolvedValue({ items: [] });

    await handler(buildEvent({ accountId: '123456789012', limit: 'not-a-number' }));

    expect(listAnalysisJobs).toHaveBeenCalledWith('123456789012', { limit: undefined, cursor: undefined });
  });
});
