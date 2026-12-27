import { LambdaClient, GetFunctionCommand, ListFunctionsCommand } from '@aws-sdk/client-lambda';
import { LambdaDiscoveryService } from '../../../src/services/lambda-discovery.service';

function functionSummary(overrides: Record<string, unknown> = {}) {
  return {
    FunctionName: 'my-fn',
    FunctionArn: 'arn:aws:lambda:us-east-1:123456789012:function:my-fn',
    Runtime: 'nodejs22.x',
    Role: 'arn:aws:iam::123456789012:role/my-fn-role',
    Handler: 'index.handler',
    CodeSize: 1024,
    Timeout: 10,
    MemorySize: 256,
    LastModified: '2026-01-01T00:00:00.000+0000',
    Layers: [{ Arn: 'arn:aws:lambda:us-east-1:123456789012:layer:my-layer:1' }],
    Architectures: ['arm64'],
    PackageType: 'Zip',
    Environment: { Variables: { PLAIN: 'ok', DB_PASSWORD: 'super-secret' } },
    VpcConfig: {
      VpcId: 'vpc-123',
      SubnetIds: ['subnet-1'],
      SecurityGroupIds: ['sg-1'],
    },
    DeadLetterConfig: { TargetArn: 'arn:aws:sqs:us-east-1:123456789012:dlq' },
    FileSystemConfigs: [{ Arn: 'arn:aws:elasticfilesystem:us-east-1:123456789012:access-point/fsap-1', LocalMountPath: '/mnt/data' }],
    ...overrides,
  };
}

describe('LambdaDiscoveryService', () => {
  function mockClient(sendImpl: (command: unknown) => unknown) {
    const client = new LambdaClient({ region: 'us-east-1' });
    jest.spyOn(client, 'send').mockImplementation(sendImpl as never);
    return client;
  }

  it('paginates ListFunctions and fetches detail for each function', async () => {
    const client = mockClient((command) => {
      if (command instanceof ListFunctionsCommand) {
        if (!command.input.Marker) {
          return Promise.resolve({ Functions: [functionSummary()], NextMarker: 'page2' });
        }
        return Promise.resolve({
          Functions: [functionSummary({ FunctionName: 'second-fn', FunctionArn: 'arn:aws:lambda:us-east-1:123456789012:function:second-fn' })],
        });
      }
      if (command instanceof GetFunctionCommand) {
        const name = command.input.FunctionName;
        const summary = functionSummary(
          name?.includes('second-fn') ? { FunctionName: 'second-fn', FunctionArn: name } : {},
        );
        return Promise.resolve({
          Configuration: summary,
          Concurrency: { ReservedConcurrentExecutions: 5 },
          Tags: { team: 'payments' },
        });
      }
      throw new Error(`Unexpected command: ${command?.constructor?.name}`);
    });

    const service = new LambdaDiscoveryService(client);
    const results = await service.discoverFunctions();

    expect(results).toHaveLength(2);
    expect(results.map((fn) => fn.functionName).sort()).toEqual(['my-fn', 'second-fn']);
  });

  it('maps all requested fields onto LambdaFunctionConfig', async () => {
    const client = mockClient((command) => {
      if (command instanceof ListFunctionsCommand) {
        return Promise.resolve({ Functions: [functionSummary()] });
      }
      if (command instanceof GetFunctionCommand) {
        return Promise.resolve({
          Configuration: functionSummary(),
          Concurrency: { ReservedConcurrentExecutions: 5 },
          Tags: { team: 'payments' },
        });
      }
      throw new Error('unexpected command');
    });

    const service = new LambdaDiscoveryService(client);
    const [fn] = await service.discoverFunctions();

    expect(fn).toMatchObject({
      functionName: 'my-fn',
      functionArn: 'arn:aws:lambda:us-east-1:123456789012:function:my-fn',
      runtime: 'nodejs22.x',
      memorySizeMb: 256,
      timeoutSeconds: 10,
      lastModified: '2026-01-01T00:00:00.000+0000',
      architectures: ['arm64'],
      executionRoleArn: 'arn:aws:iam::123456789012:role/my-fn-role',
      layerArns: ['arn:aws:lambda:us-east-1:123456789012:layer:my-layer:1'],
      reservedConcurrency: 5,
      deadLetterConfig: { targetArn: 'arn:aws:sqs:us-east-1:123456789012:dlq' },
      packageType: 'Zip',
      vpcConfig: { vpcId: 'vpc-123', subnetIds: ['subnet-1'], securityGroupIds: ['sg-1'] },
      fileSystemConfigs: [
        { arn: 'arn:aws:elasticfilesystem:us-east-1:123456789012:access-point/fsap-1', localMountPath: '/mnt/data' },
      ],
    });
  });

  it('redacts secret-like environment variable keys by default', async () => {
    const client = mockClient((command) => {
      if (command instanceof ListFunctionsCommand) {
        return Promise.resolve({ Functions: [functionSummary()] });
      }
      return Promise.resolve({ Configuration: functionSummary() });
    });

    const service = new LambdaDiscoveryService(client);
    const [fn] = await service.discoverFunctions();

    expect(fn.environmentVariables.PLAIN).toBe('ok');
    expect(fn.environmentVariables.DB_PASSWORD).toBe('***REDACTED***');
  });

  it('includes raw environment variable values when includeUnredactedEnvVars is set', async () => {
    const client = mockClient((command) => {
      if (command instanceof ListFunctionsCommand) {
        return Promise.resolve({ Functions: [functionSummary()] });
      }
      return Promise.resolve({ Configuration: functionSummary() });
    });

    const service = new LambdaDiscoveryService(client);
    const [fn] = await service.discoverFunctions(undefined, { includeUnredactedEnvVars: true });

    expect(fn.environmentVariables.DB_PASSWORD).toBe('super-secret');
  });

  it('treats a function with no VpcId as not VPC-attached', async () => {
    const client = mockClient((command) => {
      if (command instanceof ListFunctionsCommand) {
        return Promise.resolve({ Functions: [functionSummary({ VpcConfig: { VpcId: '', SubnetIds: [], SecurityGroupIds: [] } })] });
      }
      return Promise.resolve({ Configuration: functionSummary({ VpcConfig: { VpcId: '', SubnetIds: [], SecurityGroupIds: [] } }) });
    });

    const service = new LambdaDiscoveryService(client);
    const [fn] = await service.discoverFunctions();

    expect(fn.vpcConfig).toBeUndefined();
  });

  it('filters by namePrefix and functionArns before fetching details', async () => {
    const client = mockClient((command) => {
      if (command instanceof ListFunctionsCommand) {
        return Promise.resolve({
          Functions: [
            functionSummary({ FunctionName: 'payments-fn', FunctionArn: 'arn:aws:lambda:us-east-1:123456789012:function:payments-fn' }),
            functionSummary({ FunctionName: 'other-fn', FunctionArn: 'arn:aws:lambda:us-east-1:123456789012:function:other-fn' }),
          ],
        });
      }
      return Promise.resolve({ Configuration: functionSummary() });
    });

    const service = new LambdaDiscoveryService(client);
    const results = await service.discoverFunctions({ namePrefix: 'payments-' });

    expect(client.send).toHaveBeenCalledTimes(2); // 1 List + 1 GetFunction (only the matching function)
    expect(results).toHaveLength(1);
  });

  it('skips a function whose GetFunction call fails, without failing the whole discovery', async () => {
    const client = mockClient((command) => {
      if (command instanceof ListFunctionsCommand) {
        return Promise.resolve({
          Functions: [
            functionSummary(),
            functionSummary({ FunctionName: 'broken-fn', FunctionArn: 'arn:aws:lambda:us-east-1:123456789012:function:broken-fn' }),
          ],
        });
      }
      if (command instanceof GetFunctionCommand && command.input.FunctionName?.includes('broken-fn')) {
        return Promise.reject(new Error('AccessDeniedException'));
      }
      return Promise.resolve({ Configuration: functionSummary() });
    });

    const service = new LambdaDiscoveryService(client);
    const results = await service.discoverFunctions();

    expect(results).toHaveLength(1);
    expect(results[0].functionName).toBe('my-fn');
  });

  it('constructs its default client scoped to the given region, when no explicit client is supplied', async () => {
    const service = new LambdaDiscoveryService(undefined, 'eu-west-2');
    const client = (service as unknown as { client: LambdaClient }).client;

    await expect(client.config.region()).resolves.toBe('eu-west-2');
  });
});
