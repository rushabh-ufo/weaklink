import type { APIGatewayProxyEvent } from 'aws-lambda';

const putAnalysisJob = jest.fn();
jest.mock('../../../src/repositories/analysis.repository', () => ({
  AnalysisRepository: jest.fn().mockImplementation(() => ({ putAnalysisJob })),
}));

const send = jest.fn();
jest.mock('@aws-sdk/client-lambda', () => ({
  LambdaClient: jest.fn().mockImplementation(() => ({ send })),
  InvokeCommand: jest.fn().mockImplementation((input) => ({ input })),
}));

const ORIGINAL_ENV = process.env;

function buildEvent(body: unknown): APIGatewayProxyEvent {
  return {
    httpMethod: 'POST',
    path: '/analysis',
    headers: {},
    queryStringParameters: null,
    pathParameters: null,
    body: body === undefined ? null : JSON.stringify(body),
    isBase64Encoded: false,
  } as unknown as APIGatewayProxyEvent;
}

describe('start-analysis handler', () => {
  beforeEach(() => {
    jest.resetModules();
    putAnalysisJob.mockReset().mockResolvedValue(undefined);
    send.mockReset().mockResolvedValue({});
    process.env = { ...ORIGINAL_ENV, RUN_ANALYSIS_WORKER_FUNCTION_NAME: 'run-analysis-worker' };
  });

  afterAll(() => {
    process.env = ORIGINAL_ENV;
  });

  it('400s when accountId or regions is missing', async () => {
    const { handler } = await import('../../../src/handlers/start-analysis');
    const response = await handler(buildEvent({ accountId: '123456789012' }));
    expect(response.statusCode).toBe(400);
    expect(putAnalysisJob).not.toHaveBeenCalled();
  });

  it('400s when regions is an empty array', async () => {
    const { handler } = await import('../../../src/handlers/start-analysis');
    const response = await handler(buildEvent({ accountId: '123456789012', regions: [] }));
    expect(response.statusCode).toBe(400);
  });

  it('400s when regions contains an invalid AWS region', async () => {
    const { handler } = await import('../../../src/handlers/start-analysis');
    const response = await handler(buildEvent({ accountId: '123456789012', regions: ['not-a-region'] }));
    expect(response.statusCode).toBe(400);
  });

  it('400s on invalid JSON body', async () => {
    const { handler } = await import('../../../src/handlers/start-analysis');
    const event = buildEvent(undefined);
    event.body = '{not json';
    const response = await handler(event);
    expect(response.statusCode).toBe(400);
  });

  it('creates a PENDING job for one or more regions, persists it, and triggers the analysis worker asynchronously', async () => {
    const { handler } = await import('../../../src/handlers/start-analysis');
    const response = await handler(buildEvent({ accountId: '123456789012', regions: ['us-east-1', 'us-west-2'] }));

    expect(response.statusCode).toBe(202);
    const body = JSON.parse(response.body);
    expect(body).toMatchObject({ accountId: '123456789012', regions: ['us-east-1', 'us-west-2'], status: 'PENDING' });

    expect(putAnalysisJob).toHaveBeenCalledWith(expect.objectContaining({ analysisId: body.analysisId, status: 'PENDING' }));

    expect(send).toHaveBeenCalledTimes(1);
    const invoked = send.mock.calls[0][0].input;
    expect(invoked.FunctionName).toBe('run-analysis-worker');
    expect(invoked.InvocationType).toBe('Event');
    expect(JSON.parse(invoked.Payload.toString())).toEqual({
      analysisId: body.analysisId,
      accountId: '123456789012',
    });
  });

  it('deduplicates repeated regions', async () => {
    const { handler } = await import('../../../src/handlers/start-analysis');
    const response = await handler(buildEvent({ accountId: '123456789012', regions: ['us-east-1', 'us-east-1'] }));

    const body = JSON.parse(response.body);
    expect(body.regions).toEqual(['us-east-1']);
  });

  it('still returns 202 when triggering the worker fails — the job record was already created', async () => {
    send.mockRejectedValue(new Error('Lambda unavailable'));
    const { handler } = await import('../../../src/handlers/start-analysis');

    const response = await handler(buildEvent({ accountId: '123456789012', regions: ['us-east-1'] }));

    expect(response.statusCode).toBe(202);
    expect(putAnalysisJob).toHaveBeenCalledTimes(1);
  });

  it('still returns 202 without invoking Lambda when the worker function name is not configured', async () => {
    delete process.env.RUN_ANALYSIS_WORKER_FUNCTION_NAME;
    const { handler } = await import('../../../src/handlers/start-analysis');

    const response = await handler(buildEvent({ accountId: '123456789012', regions: ['us-east-1'] }));

    expect(response.statusCode).toBe(202);
    expect(send).not.toHaveBeenCalled();
  });

  it('surfaces a repository failure as a 500', async () => {
    putAnalysisJob.mockRejectedValue(new Error('DynamoDB unavailable'));
    const { handler } = await import('../../../src/handlers/start-analysis');

    const response = await handler(buildEvent({ accountId: '123456789012', regions: ['us-east-1'] }));

    expect(response.statusCode).toBe(500);
    expect(send).not.toHaveBeenCalled();
  });

  describe('inspectable account check', () => {
    const ROLE_ARN = 'arn:aws:iam::111122223333:role/weaklink-inspection-dev';

    beforeEach(() => {
      process.env.TARGET_ENVIRONMENT_ROLE_ARN = ROLE_ARN;
    });

    it('rejects an account other than the one the inspection role lives in, without creating a job', async () => {
      const { handler } = await import('../../../src/handlers/start-analysis');
      const response = await handler(buildEvent({ accountId: '999988887777', regions: ['us-east-1'] }));

      expect(response.statusCode).toBe(400);
      const body = JSON.parse(response.body);
      expect(body.code).toBe('ACCOUNT_NOT_INSPECTABLE');
      expect(body.message).toContain('111122223333');
      expect(putAnalysisJob).not.toHaveBeenCalled();
      expect(send).not.toHaveBeenCalled();
    });

    it('accepts the inspection role\'s own account', async () => {
      const { handler } = await import('../../../src/handlers/start-analysis');
      const response = await handler(buildEvent({ accountId: '111122223333', regions: ['us-east-1'] }));
      expect(response.statusCode).toBe(202);
      expect(putAnalysisJob).toHaveBeenCalled();
    });

    it('does not apply to demo jobs, which touch no AWS account', async () => {
      const { handler } = await import('../../../src/handlers/start-analysis');
      const response = await handler(buildEvent({ options: { demo: true } }));
      expect(response.statusCode).toBe(202);
      expect(JSON.parse(response.body).accountId).toBe('123456789012');
    });
  });

  describe('demo mode', () => {
    it('defaults accountId and regions to the fixed demo identity when omitted', async () => {
      const { handler } = await import('../../../src/handlers/start-analysis');
      const { DEMO_ACCOUNT_ID, DEMO_REGION } = await import('../../../src/demo/demo-fixtures');

      const response = await handler(buildEvent({ options: { demo: true } }));

      expect(response.statusCode).toBe(202);
      const body = JSON.parse(response.body);
      expect(body).toMatchObject({ accountId: DEMO_ACCOUNT_ID, regions: [DEMO_REGION], status: 'PENDING', options: { demo: true } });
      expect(putAnalysisJob).toHaveBeenCalledWith(expect.objectContaining({ accountId: DEMO_ACCOUNT_ID, regions: [DEMO_REGION] }));
    });

    it('still validates an explicitly supplied accountId/regions even in demo mode', async () => {
      const { handler } = await import('../../../src/handlers/start-analysis');
      const response = await handler(buildEvent({ regions: ['not-a-region'], options: { demo: true } }));
      expect(response.statusCode).toBe(400);
    });

    it('honors an explicitly supplied accountId/regions in demo mode instead of defaulting', async () => {
      const { handler } = await import('../../../src/handlers/start-analysis');
      const response = await handler(buildEvent({ accountId: '999999999999', regions: ['eu-west-1'], options: { demo: true } }));

      expect(response.statusCode).toBe(202);
      const body = JSON.parse(response.body);
      expect(body).toMatchObject({ accountId: '999999999999', regions: ['eu-west-1'] });
    });

    it('400s without accountId/regions when demo is not set', async () => {
      const { handler } = await import('../../../src/handlers/start-analysis');
      const response = await handler(buildEvent({ options: { demo: false } }));
      expect(response.statusCode).toBe(400);
    });
  });
});
