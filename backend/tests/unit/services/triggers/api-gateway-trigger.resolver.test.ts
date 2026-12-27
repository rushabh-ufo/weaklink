import { APIGatewayClient, GetRestApiCommand } from '@aws-sdk/client-api-gateway';
import { ApiGatewayTriggerResolver } from '../../../../src/services/triggers/api-gateway-trigger.resolver';
import { TriggerResolverContext } from '../../../../src/services/triggers/trigger-resolver';

function mockApiGatewayClient(sendImpl: (command: unknown) => unknown) {
  const client = new APIGatewayClient({ region: 'us-east-1' });
  jest.spyOn(client, 'send').mockImplementation(sendImpl as never);
  return client;
}

function contextWithApiGrant(sourceArn: string): TriggerResolverContext {
  return {
    functionArn: 'arn:aws:lambda:us-east-1:123456789012:function:my-fn',
    functionName: 'my-fn',
    policyGrants: [{ principalService: 'apigateway.amazonaws.com', sourceArn }],
  };
}

describe('ApiGatewayTriggerResolver', () => {
  it('parses api id/stage/method/path from the execute-api ARN and enriches with the API name', async () => {
    const client = mockApiGatewayClient((command) => {
      if (command instanceof GetRestApiCommand) {
        expect(command.input.restApiId).toBe('abc123');
        return Promise.resolve({ id: 'abc123', name: 'my-api' });
      }
      throw new Error('unexpected command');
    });

    const resolver = new ApiGatewayTriggerResolver(client);
    const [record] = await resolver.resolveTriggers(
      contextWithApiGrant('arn:aws:execute-api:us-east-1:123456789012:abc123/prod/POST/orders'),
    );

    expect(record).toMatchObject({
      targetType: 'API_GATEWAY',
      relationshipType: 'API_INTEGRATION',
      discoveryMethods: ['RESOURCE_POLICY'],
    });
    expect(record.metadata).toMatchObject({
      apiId: 'abc123',
      stage: 'prod',
      method: 'POST',
      resourcePath: 'orders',
      apiName: 'my-api',
    });
  });

  it('falls back to ARN-derived metadata when GetRestApi fails (e.g. an HTTP API)', async () => {
    const client = mockApiGatewayClient(() => Promise.reject(new Error('NotFoundException')));
    const resolver = new ApiGatewayTriggerResolver(client);

    const [record] = await resolver.resolveTriggers(
      contextWithApiGrant('arn:aws:execute-api:us-east-1:123456789012:abc123/*/*'),
    );

    expect(record.metadata).toMatchObject({ apiId: 'abc123', stage: '*', method: '*', resourcePath: '/' });
    expect(record.metadata?.enriched).toBe(false);
  });
});
