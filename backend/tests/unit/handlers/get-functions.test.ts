import type { APIGatewayProxyEvent } from 'aws-lambda';
import { FunctionAnalysisResult } from '../../../src/models/analysis.model';

const getFunctionAnalysisResults = jest.fn();
jest.mock('../../../src/repositories/analysis.repository', () => ({
  AnalysisRepository: jest.fn().mockImplementation(() => ({ getFunctionAnalysisResults })),
}));

import { handler } from '../../../src/handlers/get-functions';

function buildEvent(analysisId?: string): APIGatewayProxyEvent {
  return {
    httpMethod: 'GET',
    path: '/analysis/x/functions',
    headers: {},
    queryStringParameters: null,
    pathParameters: analysisId ? { analysisId } : null,
    body: null,
    isBase64Encoded: false,
  } as unknown as APIGatewayProxyEvent;
}

function result(overrides: Partial<FunctionAnalysisResult> = {}): FunctionAnalysisResult {
  return {
    analysisId: 'analysis-1',
    functionArn: 'arn:aws:lambda:us-east-1:123456789012:function:my-fn',
    functionName: 'my-fn',
    config: { runtime: 'nodejs22.x' } as FunctionAnalysisResult['config'],
    dependencies: [],
    analysisStatus: 'COMPLETE',
    ...overrides,
  };
}

describe('get-functions handler', () => {
  beforeEach(() => getFunctionAnalysisResults.mockReset());

  it('400s when analysisId is missing', async () => {
    const response = await handler(buildEvent());
    expect(response.statusCode).toBe(400);
  });

  it('maps each stored function result to a risk-summary list item', async () => {
    getFunctionAnalysisResults.mockResolvedValue([
      result({
        dependencies: [
          { targetType: 'SQS', targetId: 'q', direction: 'INBOUND_TRIGGER', confidence: 'HIGH', discoveryMethods: ['EVENT_SOURCE_MAPPING'] },
          { targetType: 'SQS', targetId: 'q2', direction: 'INBOUND_TRIGGER', confidence: 'HIGH', discoveryMethods: ['EVENT_SOURCE_MAPPING'] },
          { targetType: 'DYNAMODB', targetId: 'table', direction: 'OUTBOUND_CALL', confidence: 'HIGH', discoveryMethods: ['IAM_PERMISSION'] },
        ],
        metrics: { errorRatePercent: 2.5, throttleRatePercent: 0 } as FunctionAnalysisResult['metrics'],
        risk: { functionArn: 'a', overallRiskScore: 78, riskLevel: 'HIGH', scoringModelVersion: '1', factorBreakdown: [], resilienceMechanisms: { functionArn: 'a', implementedControls: [], missingControls: [] } },
      }),
      result({ functionArn: 'arn:...:fn-2', functionName: 'fn-2', analysisStatus: 'FAILED', errorReason: 'boom' }),
    ]);

    const response = await handler(buildEvent('analysis-1'));

    expect(getFunctionAnalysisResults).toHaveBeenCalledWith('analysis-1');
    const body = JSON.parse(response.body);
    expect(body.items).toEqual([
      {
        functionArn: 'arn:aws:lambda:us-east-1:123456789012:function:my-fn',
        functionName: 'my-fn',
        analysisStatus: 'COMPLETE',
        runtime: 'nodejs22.x',
        dependencyCount: 3,
        dependencyTargetTypes: ['SQS', 'DYNAMODB'],
        errorRatePercent: 2.5,
        throttleRatePercent: 0,
        riskTier: 'HIGH',
        riskScore: 78,
      },
      {
        functionArn: 'arn:...:fn-2',
        functionName: 'fn-2',
        analysisStatus: 'FAILED',
        runtime: 'nodejs22.x',
        dependencyCount: 0,
        dependencyTargetTypes: [],
        errorRatePercent: null,
        throttleRatePercent: null,
      },
    ]);
  });

  it('surfaces a repository failure as a 500', async () => {
    getFunctionAnalysisResults.mockRejectedValue(new Error('DynamoDB unavailable'));
    const response = await handler(buildEvent('analysis-1'));
    expect(response.statusCode).toBe(500);
  });
});
