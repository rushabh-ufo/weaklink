import type { APIGatewayProxyEvent, APIGatewayProxyResult } from 'aws-lambda';
import { okResponse } from '../utils/http-response';

export async function handler(_event: APIGatewayProxyEvent): Promise<APIGatewayProxyResult> {
  return okResponse({ status: 'ok' });
}
