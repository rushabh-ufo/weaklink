import { LambdaClient, GetPolicyCommand } from '@aws-sdk/client-lambda';
import { DependencyDiscoveryService } from '../../../src/services/dependency-discovery.service';
import { TriggerResolver, TriggerResolverContext } from '../../../src/services/triggers/trigger-resolver';
import {
  OutboundDependencyResolver,
  OutboundResolverContext,
} from '../../../src/services/dependencies/outbound-dependency-resolver';
import { DependencyRecord } from '../../../src/models/dependency.model';
import { LambdaFunctionConfig } from '../../../src/models/lambda-function.model';

function mockLambdaClient(sendImpl: (command: unknown) => unknown) {
  const client = new LambdaClient({ region: 'us-east-1' });
  jest.spyOn(client, 'send').mockImplementation(sendImpl as never);
  return client;
}

function baseFunctionConfig(overrides: Partial<LambdaFunctionConfig> = {}): LambdaFunctionConfig {
  return {
    functionName: 'my-fn',
    functionArn: 'arn:aws:lambda:us-east-1:123456789012:function:my-fn',
    runtime: 'nodejs22.x',
    memorySizeMb: 256,
    timeoutSeconds: 10,
    lastModified: '2026-01-01T00:00:00.000+0000',
    architectures: ['arm64'],
    executionRoleArn: 'arn:aws:iam::123456789012:role/my-fn-role',
    codeSizeBytes: 1024,
    packageType: 'Zip',
    environmentVariables: {},
    layerArns: [],
    fileSystemConfigs: [],
    tags: {},
    ...overrides,
  };
}

function fakeInboundResolver(records: DependencyRecord[]): TriggerResolver {
  return { resolveTriggers: jest.fn().mockResolvedValue(records) };
}

function fakeOutboundResolver(records: DependencyRecord[]): OutboundDependencyResolver {
  return { resolveDependencies: jest.fn().mockResolvedValue(records) };
}

describe('DependencyDiscoveryService', () => {
  describe('inbound resolution', () => {
    it('fetches the resource policy once and passes parsed grants to every inbound resolver', async () => {
      const policyJson = JSON.stringify({
        Statement: [
          {
            Effect: 'Allow',
            Principal: { Service: 's3.amazonaws.com' },
            Action: 'lambda:InvokeFunction',
            Condition: { ArnLike: { 'AWS:SourceArn': 'arn:aws:s3:::my-bucket' } },
          },
        ],
      });
      const lambdaClient = mockLambdaClient((command) => {
        if (command instanceof GetPolicyCommand) {
          return Promise.resolve({ Policy: policyJson });
        }
        throw new Error('unexpected command');
      });

      const resolver: TriggerResolver = {
        resolveTriggers: jest.fn(async (context: TriggerResolverContext) => {
          expect(context.policyGrants).toEqual([
            {
              sid: undefined,
              principalService: 's3.amazonaws.com',
              sourceArn: 'arn:aws:s3:::my-bucket',
              sourceAccount: undefined,
              action: 'lambda:InvokeFunction',
            },
          ]);
          return [];
        }),
      };

      const service = new DependencyDiscoveryService(lambdaClient, {
        inboundResolvers: [resolver],
        outboundResolvers: [],
      });
      await service.resolveDependencies(baseFunctionConfig());

      expect(lambdaClient.send).toHaveBeenCalledTimes(1);
      expect(resolver.resolveTriggers).toHaveBeenCalledTimes(1);
    });

    it('treats a missing resource policy (ResourceNotFoundException) as "no grants", not an error', async () => {
      const lambdaClient = mockLambdaClient(() => {
        const error = new Error('no policy');
        error.name = 'ResourceNotFoundException';
        return Promise.reject(error);
      });

      const service = new DependencyDiscoveryService(lambdaClient, {
        inboundResolvers: [fakeInboundResolver([])],
        outboundResolvers: [],
      });
      const results = await service.resolveDependencies(baseFunctionConfig());

      expect(results).toEqual([]);
    });

    it('continues with other inbound resolvers when one throws', async () => {
      const lambdaClient = mockLambdaClient(() => Promise.resolve({ Policy: undefined }));
      const throwingResolver: TriggerResolver = { resolveTriggers: jest.fn().mockRejectedValue(new Error('boom')) };
      const workingRecord: DependencyRecord = {
        targetType: 'SNS',
        targetId: 'arn:aws:sns:us-east-1:123456789012:my-topic',
        direction: 'INBOUND_TRIGGER',
        confidence: 'HIGH',
        discoveryMethods: ['RESOURCE_POLICY'],
        relationshipType: 'TOPIC_SUBSCRIPTION',
      };

      const service = new DependencyDiscoveryService(lambdaClient, {
        inboundResolvers: [throwingResolver, fakeInboundResolver([workingRecord])],
        outboundResolvers: [],
      });
      const results = await service.resolveDependencies(baseFunctionConfig());

      expect(results).toEqual([workingRecord]);
    });
  });

  describe('outbound resolution', () => {
    it('builds the outbound context from the function config (role, env vars, DLQ)', async () => {
      const lambdaClient = mockLambdaClient(() => Promise.resolve({ Policy: undefined }));
      const resolver: OutboundDependencyResolver = {
        resolveDependencies: jest.fn(async (context: OutboundResolverContext) => {
          expect(context).toMatchObject({
            functionArn: 'arn:aws:lambda:us-east-1:123456789012:function:my-fn',
            executionRoleArn: 'arn:aws:iam::123456789012:role/my-fn-role',
            environmentVariables: { TABLE_NAME: 'orders' },
            deadLetterConfig: { targetArn: 'arn:aws:sqs:us-east-1:123456789012:dlq' },
          });
          return [];
        }),
      };

      const service = new DependencyDiscoveryService(lambdaClient, {
        inboundResolvers: [],
        outboundResolvers: [resolver],
      });
      await service.resolveDependencies(
        baseFunctionConfig({
          environmentVariables: { TABLE_NAME: 'orders' },
          deadLetterConfig: { targetArn: 'arn:aws:sqs:us-east-1:123456789012:dlq' },
        }),
      );

      expect(resolver.resolveDependencies).toHaveBeenCalledTimes(1);
    });

    it('continues with other outbound resolvers when one throws', async () => {
      const lambdaClient = mockLambdaClient(() => Promise.resolve({ Policy: undefined }));
      const throwingResolver: OutboundDependencyResolver = {
        resolveDependencies: jest.fn().mockRejectedValue(new Error('boom')),
      };
      const workingRecord: DependencyRecord = {
        targetType: 'DYNAMODB',
        targetId: 'arn:aws:dynamodb:us-east-1:123456789012:table/orders',
        direction: 'OUTBOUND_CALL',
        confidence: 'LOW',
        discoveryMethods: ['IAM_PERMISSION'],
      };

      const service = new DependencyDiscoveryService(lambdaClient, {
        inboundResolvers: [],
        outboundResolvers: [throwingResolver, fakeOutboundResolver([workingRecord])],
      });
      const results = await service.resolveDependencies(baseFunctionConfig());

      expect(results).toEqual([workingRecord]);
    });

    it('caps confidence at LOW when only an IAM permission is found', async () => {
      const lambdaClient = mockLambdaClient(() => Promise.resolve({ Policy: undefined }));
      const record: DependencyRecord = {
        targetType: 'S3',
        targetId: 'arn:aws:s3:::my-bucket',
        direction: 'OUTBOUND_CALL',
        confidence: 'LOW',
        discoveryMethods: ['IAM_PERMISSION'],
      };

      const service = new DependencyDiscoveryService(lambdaClient, {
        inboundResolvers: [],
        outboundResolvers: [fakeOutboundResolver([record])],
      });
      const [result] = await service.resolveDependencies(baseFunctionConfig());

      expect(result.confidence).toBe('LOW');
    });

    it('raises confidence to MEDIUM for an env-var-only match', async () => {
      const lambdaClient = mockLambdaClient(() => Promise.resolve({ Policy: undefined }));
      const record: DependencyRecord = {
        targetType: 'SQS',
        targetId: 'arn:aws:sqs:us-east-1:123456789012:my-queue',
        direction: 'OUTBOUND_CALL',
        confidence: 'MEDIUM',
        discoveryMethods: ['ENV_VAR_PATTERN'],
      };

      const service = new DependencyDiscoveryService(lambdaClient, {
        inboundResolvers: [],
        outboundResolvers: [fakeOutboundResolver([record])],
      });
      const [result] = await service.resolveDependencies(baseFunctionConfig());

      expect(result.confidence).toBe('MEDIUM');
    });

    it('raises confidence to HIGH when IAM permission and env var corroborate the same resource', async () => {
      const lambdaClient = mockLambdaClient(() => Promise.resolve({ Policy: undefined }));
      const targetId = 'arn:aws:dynamodb:us-east-1:123456789012:table/orders';
      const iamRecord: DependencyRecord = {
        targetType: 'DYNAMODB',
        targetId,
        direction: 'OUTBOUND_CALL',
        confidence: 'LOW',
        discoveryMethods: ['IAM_PERMISSION'],
      };
      const envRecord: DependencyRecord = {
        targetType: 'DYNAMODB',
        targetId,
        direction: 'OUTBOUND_CALL',
        confidence: 'MEDIUM',
        discoveryMethods: ['ENV_VAR_PATTERN'],
      };

      const service = new DependencyDiscoveryService(lambdaClient, {
        inboundResolvers: [],
        outboundResolvers: [fakeOutboundResolver([iamRecord]), fakeOutboundResolver([envRecord])],
      });
      const results = await service.resolveDependencies(baseFunctionConfig());

      expect(results).toHaveLength(1);
      expect(results[0].confidence).toBe('HIGH');
      expect(results[0].discoveryMethods.sort()).toEqual(['ENV_VAR_PATTERN', 'IAM_PERMISSION']);
    });

    it('always reports HIGH confidence for an explicit event invoke config destination', async () => {
      const lambdaClient = mockLambdaClient(() => Promise.resolve({ Policy: undefined }));
      const record: DependencyRecord = {
        targetType: 'SNS',
        targetId: 'arn:aws:sns:us-east-1:123456789012:failures-topic',
        direction: 'OUTBOUND_CALL',
        confidence: 'HIGH',
        discoveryMethods: ['EVENT_INVOKE_CONFIG'],
      };

      const service = new DependencyDiscoveryService(lambdaClient, {
        inboundResolvers: [],
        outboundResolvers: [fakeOutboundResolver([record])],
      });
      const [result] = await service.resolveDependencies(baseFunctionConfig());

      expect(result.confidence).toBe('HIGH');
    });

    it('keeps inbound and outbound records for the same target ARN as separate entries', async () => {
      const lambdaClient = mockLambdaClient(() => Promise.resolve({ Policy: undefined }));
      const targetId = 'arn:aws:sns:us-east-1:123456789012:shared-topic';
      const inboundRecord: DependencyRecord = {
        targetType: 'SNS',
        targetId,
        direction: 'INBOUND_TRIGGER',
        confidence: 'HIGH',
        discoveryMethods: ['RESOURCE_POLICY'],
        relationshipType: 'TOPIC_SUBSCRIPTION',
      };
      const outboundRecord: DependencyRecord = {
        targetType: 'SNS',
        targetId,
        direction: 'OUTBOUND_CALL',
        confidence: 'LOW',
        discoveryMethods: ['IAM_PERMISSION'],
      };

      const service = new DependencyDiscoveryService(lambdaClient, {
        inboundResolvers: [fakeInboundResolver([inboundRecord])],
        outboundResolvers: [fakeOutboundResolver([outboundRecord])],
      });
      const results = await service.resolveDependencies(baseFunctionConfig());

      expect(results).toHaveLength(2);
      expect(results.find((r) => r.direction === 'INBOUND_TRIGGER')?.confidence).toBe('HIGH');
      expect(results.find((r) => r.direction === 'OUTBOUND_CALL')?.confidence).toBe('LOW');
    });
  });

  describe('optional source-code analysis (spec: disabled by default)', () => {
    it('does not invoke the source-code resolver when no options are passed', async () => {
      const lambdaClient = mockLambdaClient(() => Promise.resolve({ Policy: undefined }));
      const sourceCodeResolver = fakeOutboundResolver([]);

      const service = new DependencyDiscoveryService(lambdaClient, {
        inboundResolvers: [],
        outboundResolvers: [],
        sourceCodeResolver,
      });
      await service.resolveDependencies(baseFunctionConfig());

      expect(sourceCodeResolver.resolveDependencies).not.toHaveBeenCalled();
    });

    it('does not invoke the source-code resolver when enableSourceCodeAnalysis is false', async () => {
      const lambdaClient = mockLambdaClient(() => Promise.resolve({ Policy: undefined }));
      const sourceCodeResolver = fakeOutboundResolver([]);

      const service = new DependencyDiscoveryService(lambdaClient, {
        inboundResolvers: [],
        outboundResolvers: [],
        sourceCodeResolver,
      });
      await service.resolveDependencies(baseFunctionConfig(), { enableSourceCodeAnalysis: false });

      expect(sourceCodeResolver.resolveDependencies).not.toHaveBeenCalled();
    });

    it('invokes the source-code resolver only when enableSourceCodeAnalysis is true, and merges its results', async () => {
      const lambdaClient = mockLambdaClient(() => Promise.resolve({ Policy: undefined }));
      const sourceCodeRecord: DependencyRecord = {
        targetType: 'S3',
        targetId: 'arn:aws:s3:::my-bucket',
        direction: 'OUTBOUND_CALL',
        confidence: 'MEDIUM',
        discoveryMethods: ['SOURCE_CODE'],
        metadata: { sourceFile: 'index.js', parameter: 'Bucket' },
      };
      const sourceCodeResolver = fakeOutboundResolver([sourceCodeRecord]);

      const service = new DependencyDiscoveryService(lambdaClient, {
        inboundResolvers: [],
        outboundResolvers: [],
        sourceCodeResolver,
      });
      const results = await service.resolveDependencies(baseFunctionConfig(), {
        enableSourceCodeAnalysis: true,
      });

      expect(sourceCodeResolver.resolveDependencies).toHaveBeenCalledTimes(1);
      expect(results).toEqual([sourceCodeRecord]);
    });

    it('raises confidence to HIGH when a source-code finding is corroborated by an IAM permission', async () => {
      const lambdaClient = mockLambdaClient(() => Promise.resolve({ Policy: undefined }));
      const targetId = 'arn:aws:dynamodb:*:*:table/Orders';
      const iamRecord: DependencyRecord = {
        targetType: 'DYNAMODB',
        targetId,
        direction: 'OUTBOUND_CALL',
        confidence: 'LOW',
        discoveryMethods: ['IAM_PERMISSION'],
      };
      const sourceCodeRecord: DependencyRecord = {
        targetType: 'DYNAMODB',
        targetId,
        direction: 'OUTBOUND_CALL',
        confidence: 'MEDIUM',
        discoveryMethods: ['SOURCE_CODE'],
      };

      const service = new DependencyDiscoveryService(lambdaClient, {
        inboundResolvers: [],
        outboundResolvers: [fakeOutboundResolver([iamRecord])],
        sourceCodeResolver: fakeOutboundResolver([sourceCodeRecord]),
      });
      const results = await service.resolveDependencies(baseFunctionConfig(), {
        enableSourceCodeAnalysis: true,
      });

      expect(results).toHaveLength(1);
      expect(results[0].confidence).toBe('HIGH');
      expect(results[0].discoveryMethods.sort()).toEqual(['IAM_PERMISSION', 'SOURCE_CODE']);
    });
  });

  it('constructs its default Lambda client scoped to the given region, when no explicit client is supplied', async () => {
    const service = new DependencyDiscoveryService(undefined, undefined, 'eu-central-1');
    const client = (service as unknown as { lambdaClient: LambdaClient }).lambdaClient;

    await expect(client.config.region()).resolves.toBe('eu-central-1');
  });
});
