import type { APIGatewayProxyEvent } from 'aws-lambda';
import { FunctionAnalysisResult } from '../../../src/models/analysis.model';

const getFunctionAnalysisResult = jest.fn();
jest.mock('../../../src/repositories/analysis.repository', () => ({
  AnalysisRepository: jest.fn().mockImplementation(() => ({ getFunctionAnalysisResult })),
}));

import { handler } from '../../../src/handlers/get-function-details';

function buildEvent(pathParameters: Record<string, string> | null): APIGatewayProxyEvent {
  return {
    httpMethod: 'GET',
    path: '/analysis/x/functions/y',
    headers: {},
    queryStringParameters: null,
    pathParameters,
    body: null,
    isBase64Encoded: false,
  } as unknown as APIGatewayProxyEvent;
}

function result(): FunctionAnalysisResult {
  return {
    analysisId: 'analysis-1',
    functionArn: 'arn:aws:lambda:us-east-1:123456789012:function:my-fn',
    functionName: 'my-fn',
    config: {} as FunctionAnalysisResult['config'],
    dependencies: [],
    analysisStatus: 'COMPLETE',
  };
}

describe('get-function-details handler', () => {
  beforeEach(() => getFunctionAnalysisResult.mockReset());

  it('400s when analysisId or functionArn is missing', async () => {
    expect((await handler(buildEvent({ analysisId: 'a1' }))).statusCode).toBe(400);
    expect((await handler(buildEvent(null))).statusCode).toBe(400);
  });

  it('URL-decodes the functionArn path parameter before querying the repository', async () => {
    getFunctionAnalysisResult.mockResolvedValue(result());
    const arn = 'arn:aws:lambda:us-east-1:123456789012:function:my-fn';

    await handler(buildEvent({ analysisId: 'analysis-1', functionArn: encodeURIComponent(arn) }));

    expect(getFunctionAnalysisResult).toHaveBeenCalledWith('analysis-1', arn);
  });

  it('returns 404 when the repository finds nothing', async () => {
    getFunctionAnalysisResult.mockResolvedValue(undefined);
    const response = await handler(buildEvent({ analysisId: 'analysis-1', functionArn: 'arn:...:fn' }));
    expect(response.statusCode).toBe(404);
  });

  it('returns the full stored result on success', async () => {
    getFunctionAnalysisResult.mockResolvedValue(result());
    const response = await handler(buildEvent({ analysisId: 'analysis-1', functionArn: 'arn:...:fn' }));
    expect(response.statusCode).toBe(200);
    expect(JSON.parse(response.body).functionName).toBe('my-fn');
  });
});
