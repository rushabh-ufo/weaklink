import type { APIGatewayProxyEvent } from 'aws-lambda';
import { handler } from '../../../src/handlers/health';

function buildEvent(): APIGatewayProxyEvent {
  return {
    httpMethod: 'GET',
    path: '/health',
    headers: {},
    queryStringParameters: null,
    pathParameters: null,
    body: null,
    isBase64Encoded: false,
  } as unknown as APIGatewayProxyEvent;
}

describe('health handler', () => {
  it('returns HTTP 200 with { status: "ok" }', async () => {
    const result = await handler(buildEvent());

    expect(result.statusCode).toBe(200);
    expect(JSON.parse(result.body)).toEqual({ status: 'ok' });
  });

  it('includes a CORS header', async () => {
    const result = await handler(buildEvent());

    expect(result.headers).toHaveProperty('Access-Control-Allow-Origin');
  });
});
