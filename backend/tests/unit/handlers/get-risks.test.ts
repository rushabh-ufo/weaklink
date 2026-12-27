import type { APIGatewayProxyEvent } from 'aws-lambda';

const getRiskSummaries = jest.fn();
jest.mock('../../../src/repositories/analysis.repository', () => ({
  AnalysisRepository: jest.fn().mockImplementation(() => ({ getRiskSummaries })),
}));

import { handler } from '../../../src/handlers/get-risks';

function buildEvent(analysisId?: string): APIGatewayProxyEvent {
  return {
    httpMethod: 'GET',
    path: '/analysis/x/risks',
    headers: {},
    queryStringParameters: null,
    pathParameters: analysisId ? { analysisId } : null,
    body: null,
    isBase64Encoded: false,
  } as unknown as APIGatewayProxyEvent;
}

describe('get-risks handler', () => {
  beforeEach(() => getRiskSummaries.mockReset());

  it('400s when analysisId is missing', async () => {
    expect((await handler(buildEvent())).statusCode).toBe(400);
  });

  it('returns the risk summaries from the repository', async () => {
    getRiskSummaries.mockResolvedValue([{ functionArn: 'arn:...:fn', functionName: 'fn', riskTier: 'HIGH', riskScore: 78 }]);

    const response = await handler(buildEvent('analysis-1'));

    expect(getRiskSummaries).toHaveBeenCalledWith('analysis-1');
    expect(JSON.parse(response.body)).toEqual({
      analysisId: 'analysis-1',
      items: [{ functionArn: 'arn:...:fn', functionName: 'fn', riskTier: 'HIGH', riskScore: 78 }],
    });
  });
});
