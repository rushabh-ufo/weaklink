import type { APIGatewayProxyEvent } from 'aws-lambda';

const getDependencyGraph = jest.fn();
jest.mock('../../../src/repositories/analysis.repository', () => ({
  AnalysisRepository: jest.fn().mockImplementation(() => ({ getDependencyGraph })),
}));

import { handler } from '../../../src/handlers/get-dependency-graph';

function buildEvent(analysisId?: string): APIGatewayProxyEvent {
  return {
    httpMethod: 'GET',
    path: '/analysis/x/graph',
    headers: {},
    queryStringParameters: null,
    pathParameters: analysisId ? { analysisId } : null,
    body: null,
    isBase64Encoded: false,
  } as unknown as APIGatewayProxyEvent;
}

describe('get-dependency-graph handler', () => {
  beforeEach(() => getDependencyGraph.mockReset());

  it('400s when analysisId is missing', async () => {
    expect((await handler(buildEvent())).statusCode).toBe(400);
  });

  it('returns the stored graph when one exists', async () => {
    getDependencyGraph.mockResolvedValue({ analysisId: 'analysis-1', nodes: [{ id: 'a', type: 'LAMBDA', label: 'a' }], edges: [] });

    const response = await handler(buildEvent('analysis-1'));

    expect(JSON.parse(response.body).nodes).toHaveLength(1);
  });

  it('returns an empty graph (not a 404) when none has been built yet', async () => {
    getDependencyGraph.mockResolvedValue(undefined);

    const response = await handler(buildEvent('analysis-1'));

    expect(response.statusCode).toBe(200);
    expect(JSON.parse(response.body)).toEqual({ analysisId: 'analysis-1', nodes: [], edges: [] });
  });
});
