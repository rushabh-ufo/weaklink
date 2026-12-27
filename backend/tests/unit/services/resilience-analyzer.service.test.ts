import { LambdaClient, GetFunctionEventInvokeConfigCommand } from '@aws-sdk/client-lambda';
import { SQSClient, GetQueueAttributesCommand } from '@aws-sdk/client-sqs';
import { SFNClient, DescribeStateMachineCommand } from '@aws-sdk/client-sfn';
import { ResilienceAnalyzerService } from '../../../src/services/resilience-analyzer.service';
import { LambdaFunctionConfig } from '../../../src/models/lambda-function.model';
import { DependencyRecord, DependencyTargetType } from '../../../src/models/dependency.model';
import { ResilienceControl } from '../../../src/models/resilience.model';

function mockClient<T extends { send: unknown }>(factory: () => T, sendImpl: (command: unknown) => unknown): T {
  const client = factory();
  jest.spyOn(client as never, 'send').mockImplementation(sendImpl as never);
  return client;
}

function functionConfig(overrides: Partial<LambdaFunctionConfig> = {}): LambdaFunctionConfig {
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

function inboundTrigger(
  targetType: DependencyTargetType,
  targetId: string,
  relationshipType: DependencyRecord['relationshipType'],
  overrides: Partial<DependencyRecord> = {},
): DependencyRecord {
  return {
    targetType,
    targetId,
    direction: 'INBOUND_TRIGGER',
    confidence: 'HIGH',
    discoveryMethods: ['EVENT_SOURCE_MAPPING'],
    relationshipType,
    ...overrides,
  };
}

function outboundDep(targetType: DependencyTargetType, targetId: string): DependencyRecord {
  return { targetType, targetId, direction: 'OUTBOUND_CALL', confidence: 'HIGH', discoveryMethods: ['IAM_PERMISSION'] };
}

function find(controls: ResilienceControl[], category: string): ResilienceControl | undefined {
  return controls.find((c) => c.category === category);
}

function rejectingClient<T extends { send: unknown }>(factory: () => T): T {
  return mockClient(factory, () => Promise.reject(new Error('unused in this test')));
}

describe('ResilienceAnalyzerService', () => {
  describe('LAMBDA_DLQ and RESERVED_CONCURRENCY (pure config detector)', () => {
    it('detects a configured DLQ as implemented', async () => {
      const lambda = rejectingClient(() => new LambdaClient({ region: 'us-east-1' }));
      const service = new ResilienceAnalyzerService(lambda, rejectingClient(() => new SQSClient({ region: 'us-east-1' })), rejectingClient(() => new SFNClient({ region: 'us-east-1' })));
      // GetFunctionEventInvokeConfig will be called too (applicable, no inbound trigger) — make it 404 cleanly.
      jest.spyOn(lambda, 'send').mockImplementation(() => {
        const err = new Error('none');
        err.name = 'ResourceNotFoundException';
        return Promise.reject(err);
      });

      const result = await service.analyze(
        functionConfig({ deadLetterConfig: { targetArn: 'arn:aws:sqs:us-east-1:123456789012:dlq' } }),
        [],
      );

      expect(find(result.implementedControls, 'LAMBDA_DLQ')).toMatchObject({
        scope: 'arn:aws:lambda:us-east-1:123456789012:function:my-fn',
        evidence: { targetArn: 'arn:aws:sqs:us-east-1:123456789012:dlq' },
      });
    });

    it('reports LAMBDA_DLQ as missing when absent and applicable', async () => {
      const lambda = rejectingClient(() => new LambdaClient({ region: 'us-east-1' }));
      jest.spyOn(lambda, 'send').mockImplementation(() => {
        const err = new Error('none');
        err.name = 'ResourceNotFoundException';
        return Promise.reject(err);
      });
      const service = new ResilienceAnalyzerService(lambda, rejectingClient(() => new SQSClient({ region: 'us-east-1' })), rejectingClient(() => new SFNClient({ region: 'us-east-1' })));

      const result = await service.analyze(functionConfig(), []);

      expect(find(result.missingControls, 'LAMBDA_DLQ')).toBeDefined();
    });

    it('omits LAMBDA_DLQ entirely for a function invoked only via API Gateway', async () => {
      const service = new ResilienceAnalyzerService(
        rejectingClient(() => new LambdaClient({ region: 'us-east-1' })),
        rejectingClient(() => new SQSClient({ region: 'us-east-1' })),
        rejectingClient(() => new SFNClient({ region: 'us-east-1' })),
      );

      const deps = [inboundTrigger('API_GATEWAY', 'arn:aws:execute-api:...:abc/prod/GET/x', 'API_INTEGRATION')];
      const result = await service.analyze(functionConfig(), deps);

      expect(find(result.implementedControls, 'LAMBDA_DLQ')).toBeUndefined();
      expect(find(result.missingControls, 'LAMBDA_DLQ')).toBeUndefined();
    });

    it('treats reserved concurrency of exactly 0 as missing (it throttles everything)', async () => {
      const lambda = rejectingClient(() => new LambdaClient({ region: 'us-east-1' }));
      jest.spyOn(lambda, 'send').mockImplementation(() => {
        const err = new Error('none');
        err.name = 'ResourceNotFoundException';
        return Promise.reject(err);
      });
      const service = new ResilienceAnalyzerService(lambda, rejectingClient(() => new SQSClient({ region: 'us-east-1' })), rejectingClient(() => new SFNClient({ region: 'us-east-1' })));

      const result = await service.analyze(functionConfig({ reservedConcurrency: 0 }), []);

      expect(find(result.missingControls, 'RESERVED_CONCURRENCY')).toBeDefined();
    });

    it('detects a positive reserved concurrency as implemented', async () => {
      const lambda = rejectingClient(() => new LambdaClient({ region: 'us-east-1' }));
      jest.spyOn(lambda, 'send').mockImplementation(() => {
        const err = new Error('none');
        err.name = 'ResourceNotFoundException';
        return Promise.reject(err);
      });
      const service = new ResilienceAnalyzerService(lambda, rejectingClient(() => new SQSClient({ region: 'us-east-1' })), rejectingClient(() => new SFNClient({ region: 'us-east-1' })));

      const result = await service.analyze(functionConfig({ reservedConcurrency: 5 }), []);

      expect(find(result.implementedControls, 'RESERVED_CONCURRENCY')).toMatchObject({
        evidence: { reservedConcurrency: 5 },
      });
    });
  });

  describe('LAMBDA_DESTINATION_ON_SUCCESS / ON_FAILURE / ASYNC_RETRY_CONFIG', () => {
    it('detects destinations and retry attempts from GetFunctionEventInvokeConfig', async () => {
      const lambda = mockClient(() => new LambdaClient({ region: 'us-east-1' }), (command) => {
        if (command instanceof GetFunctionEventInvokeConfigCommand) {
          return Promise.resolve({
            DestinationConfig: {
              OnSuccess: { Destination: 'arn:aws:sns:us-east-1:123456789012:success' },
              OnFailure: { Destination: 'arn:aws:sqs:us-east-1:123456789012:failure' },
            },
            MaximumRetryAttempts: 1,
          });
        }
        throw new Error('unexpected command');
      });
      const service = new ResilienceAnalyzerService(lambda, rejectingClient(() => new SQSClient({ region: 'us-east-1' })), rejectingClient(() => new SFNClient({ region: 'us-east-1' })));

      const result = await service.analyze(functionConfig(), []);

      expect(find(result.implementedControls, 'LAMBDA_DESTINATION_ON_SUCCESS')).toMatchObject({
        evidence: { destination: 'arn:aws:sns:us-east-1:123456789012:success' },
      });
      expect(find(result.implementedControls, 'LAMBDA_DESTINATION_ON_FAILURE')).toMatchObject({
        evidence: { destination: 'arn:aws:sqs:us-east-1:123456789012:failure' },
      });
      expect(find(result.implementedControls, 'LAMBDA_ASYNC_RETRY_CONFIG')).toMatchObject({
        evidence: { maximumRetryAttempts: 1 },
      });
    });

    it('treats zero retry attempts as missing', async () => {
      const lambda = mockClient(() => new LambdaClient({ region: 'us-east-1' }), () => Promise.resolve({ MaximumRetryAttempts: 0 }));
      const service = new ResilienceAnalyzerService(lambda, rejectingClient(() => new SQSClient({ region: 'us-east-1' })), rejectingClient(() => new SFNClient({ region: 'us-east-1' })));

      const result = await service.analyze(functionConfig(), []);

      expect(find(result.missingControls, 'LAMBDA_ASYNC_RETRY_CONFIG')).toBeDefined();
    });

    it('treats no explicit config (ResourceNotFoundException) as the AWS platform default, not missing', async () => {
      const lambda = mockClient(() => new LambdaClient({ region: 'us-east-1' }), () => {
        const err = new Error('none configured');
        err.name = 'ResourceNotFoundException';
        return Promise.reject(err);
      });
      const service = new ResilienceAnalyzerService(lambda, rejectingClient(() => new SQSClient({ region: 'us-east-1' })), rejectingClient(() => new SFNClient({ region: 'us-east-1' })));

      const result = await service.analyze(functionConfig(), []);

      expect(find(result.implementedControls, 'LAMBDA_ASYNC_RETRY_CONFIG')).toMatchObject({
        evidence: { maximumRetryAttempts: 'default (2)' },
      });
      expect(find(result.missingControls, 'LAMBDA_DESTINATION_ON_FAILURE')).toBeDefined(); // no destination configured
    });

    it('is not applicable at all for a purely API-Gateway-invoked function', async () => {
      const lambda = rejectingClient(() => new LambdaClient({ region: 'us-east-1' }));
      const service = new ResilienceAnalyzerService(lambda, rejectingClient(() => new SQSClient({ region: 'us-east-1' })), rejectingClient(() => new SFNClient({ region: 'us-east-1' })));

      const deps = [inboundTrigger('API_GATEWAY', 'arn:aws:execute-api:...:abc/prod/GET/x', 'API_INTEGRATION')];
      const result = await service.analyze(functionConfig(), deps);

      expect(lambda.send).not.toHaveBeenCalled();
      expect(find(result.implementedControls, 'LAMBDA_ASYNC_RETRY_CONFIG')).toBeUndefined();
      expect(find(result.missingControls, 'LAMBDA_ASYNC_RETRY_CONFIG')).toBeUndefined();
    });
  });

  describe('EVENT_SOURCE_MAPPING_RETRY_CONFIG', () => {
    it('detects a configured retry count as implemented', async () => {
      const lambda = mockClient(() => new LambdaClient({ region: 'us-east-1' }), () => {
        const err = new Error('none');
        err.name = 'ResourceNotFoundException';
        return Promise.reject(err);
      });
      const service = new ResilienceAnalyzerService(lambda, rejectingClient(() => new SQSClient({ region: 'us-east-1' })), rejectingClient(() => new SFNClient({ region: 'us-east-1' })));

      const deps = [
        inboundTrigger('SQS', 'arn:aws:sqs:us-east-1:123456789012:q', 'EVENT_SOURCE_MAPPING', {
          metadata: { maximumRetryAttempts: 3 },
        }),
      ];
      const result = await service.analyze(functionConfig(), deps);

      expect(find(result.implementedControls, 'EVENT_SOURCE_MAPPING_RETRY_CONFIG')).toMatchObject({
        scope: 'arn:aws:sqs:us-east-1:123456789012:q',
      });
    });

    it('treats -1 (infinite retries) as implemented', async () => {
      const lambda = mockClient(() => new LambdaClient({ region: 'us-east-1' }), () => {
        const err = new Error('none');
        err.name = 'ResourceNotFoundException';
        return Promise.reject(err);
      });
      const service = new ResilienceAnalyzerService(lambda, rejectingClient(() => new SQSClient({ region: 'us-east-1' })), rejectingClient(() => new SFNClient({ region: 'us-east-1' })));

      const deps = [
        inboundTrigger('KINESIS', 'arn:aws:kinesis:us-east-1:123456789012:stream/s', 'EVENT_SOURCE_MAPPING', {
          metadata: { maximumRetryAttempts: -1 },
        }),
      ];
      const result = await service.analyze(functionConfig(), deps);

      expect(find(result.implementedControls, 'EVENT_SOURCE_MAPPING_RETRY_CONFIG')).toBeDefined();
    });

    it('treats zero retries as missing', async () => {
      const lambda = mockClient(() => new LambdaClient({ region: 'us-east-1' }), () => {
        const err = new Error('none');
        err.name = 'ResourceNotFoundException';
        return Promise.reject(err);
      });
      const service = new ResilienceAnalyzerService(lambda, rejectingClient(() => new SQSClient({ region: 'us-east-1' })), rejectingClient(() => new SFNClient({ region: 'us-east-1' })));

      const deps = [
        inboundTrigger('SQS', 'arn:aws:sqs:us-east-1:123456789012:q', 'EVENT_SOURCE_MAPPING', {
          metadata: { maximumRetryAttempts: 0 },
        }),
      ];
      const result = await service.analyze(functionConfig(), deps);

      expect(find(result.missingControls, 'EVENT_SOURCE_MAPPING_RETRY_CONFIG')).toBeDefined();
    });
  });

  describe('EVENTBRIDGE_RETRY_POLICY', () => {
    it('treats an absent retry policy as implemented via the EventBridge platform default', async () => {
      const lambda = mockClient(() => new LambdaClient({ region: 'us-east-1' }), () => {
        const err = new Error('none');
        err.name = 'ResourceNotFoundException';
        return Promise.reject(err);
      });
      const service = new ResilienceAnalyzerService(lambda, rejectingClient(() => new SQSClient({ region: 'us-east-1' })), rejectingClient(() => new SFNClient({ region: 'us-east-1' })));

      const deps = [inboundTrigger('EVENTBRIDGE', 'arn:aws:events:us-east-1:123456789012:rule/r', 'RULE_TARGET')];
      const result = await service.analyze(functionConfig(), deps);

      expect(find(result.implementedControls, 'EVENTBRIDGE_RETRY_POLICY')).toMatchObject({
        evidence: { maximumRetryAttempts: 'default (185 retries over 24h)' },
      });
    });

    it('treats an explicit MaximumRetryAttempts of 0 as missing', async () => {
      const lambda = mockClient(() => new LambdaClient({ region: 'us-east-1' }), () => {
        const err = new Error('none');
        err.name = 'ResourceNotFoundException';
        return Promise.reject(err);
      });
      const service = new ResilienceAnalyzerService(lambda, rejectingClient(() => new SQSClient({ region: 'us-east-1' })), rejectingClient(() => new SFNClient({ region: 'us-east-1' })));

      const deps = [
        inboundTrigger('EVENTBRIDGE', 'arn:aws:events:us-east-1:123456789012:rule/r', 'RULE_TARGET', {
          metadata: { retryPolicy: { MaximumRetryAttempts: 0 } },
        }),
      ];
      const result = await service.analyze(functionConfig(), deps);

      expect(find(result.missingControls, 'EVENTBRIDGE_RETRY_POLICY')).toBeDefined();
    });
  });

  describe('SQS_REDRIVE_POLICY', () => {
    it('detects a configured redrive policy as implemented', async () => {
      const lambda = mockClient(() => new LambdaClient({ region: 'us-east-1' }), () => {
        const err = new Error('none');
        err.name = 'ResourceNotFoundException';
        return Promise.reject(err);
      });
      const sqs = mockClient(() => new SQSClient({ region: 'us-east-1' }), (command) => {
        if (command instanceof GetQueueAttributesCommand) {
          expect(command.input.QueueUrl).toBe('https://sqs.us-east-1.amazonaws.com/123456789012/my-queue');
          return Promise.resolve({
            Attributes: { RedrivePolicy: '{"deadLetterTargetArn":"arn:aws:sqs:us-east-1:123456789012:dlq","maxReceiveCount":5}' },
          });
        }
        throw new Error('unexpected command');
      });
      const service = new ResilienceAnalyzerService(lambda, sqs, rejectingClient(() => new SFNClient({ region: 'us-east-1' })));

      const deps = [outboundDep('SQS', 'arn:aws:sqs:us-east-1:123456789012:my-queue')];
      const result = await service.analyze(functionConfig(), deps);

      expect(find(result.implementedControls, 'SQS_REDRIVE_POLICY')).toMatchObject({
        scope: 'arn:aws:sqs:us-east-1:123456789012:my-queue',
        evidence: { deadLetterTargetArn: 'arn:aws:sqs:us-east-1:123456789012:dlq', maxReceiveCount: 5 },
      });
    });

    it('reports missing when the queue has no redrive policy', async () => {
      const lambda = mockClient(() => new LambdaClient({ region: 'us-east-1' }), () => {
        const err = new Error('none');
        err.name = 'ResourceNotFoundException';
        return Promise.reject(err);
      });
      const sqs = mockClient(() => new SQSClient({ region: 'us-east-1' }), () => Promise.resolve({ Attributes: {} }));
      const service = new ResilienceAnalyzerService(lambda, sqs, rejectingClient(() => new SFNClient({ region: 'us-east-1' })));

      const deps = [outboundDep('SQS', 'arn:aws:sqs:us-east-1:123456789012:my-queue')];
      const result = await service.analyze(functionConfig(), deps);

      expect(find(result.missingControls, 'SQS_REDRIVE_POLICY')).toBeDefined();
    });

    it('skips a queue entirely (no result either way) when GetQueueAttributes fails', async () => {
      const lambda = mockClient(() => new LambdaClient({ region: 'us-east-1' }), () => {
        const err = new Error('none');
        err.name = 'ResourceNotFoundException';
        return Promise.reject(err);
      });
      const sqs = mockClient(() => new SQSClient({ region: 'us-east-1' }), () => Promise.reject(new Error('AccessDenied')));
      const service = new ResilienceAnalyzerService(lambda, sqs, rejectingClient(() => new SFNClient({ region: 'us-east-1' })));

      const deps = [outboundDep('SQS', 'arn:aws:sqs:us-east-1:123456789012:my-queue')];
      const result = await service.analyze(functionConfig(), deps);

      expect(find(result.implementedControls, 'SQS_REDRIVE_POLICY')).toBeUndefined();
      expect(find(result.missingControls, 'SQS_REDRIVE_POLICY')).toBeUndefined();
    });
  });

  describe('STEP_FUNCTIONS_RETRY_CATCH', () => {
    it('detects Retry/Catch anywhere in the state machine definition, including nested inside Parallel/Map', async () => {
      const lambda = mockClient(() => new LambdaClient({ region: 'us-east-1' }), () => {
        const err = new Error('none');
        err.name = 'ResourceNotFoundException';
        return Promise.reject(err);
      });
      const sfn = mockClient(() => new SFNClient({ region: 'us-east-1' }), (command) => {
        if (command instanceof DescribeStateMachineCommand) {
          return Promise.resolve({
            definition: JSON.stringify({
              StartAt: 'DoWork',
              States: {
                DoWork: {
                  Type: 'Parallel',
                  Branches: [
                    { StartAt: 'A', States: { A: { Type: 'Task', Resource: 'x', Catch: [{ ErrorEquals: ['States.ALL'] }], End: true } } },
                  ],
                  End: true,
                },
              },
            }),
          });
        }
        throw new Error('unexpected command');
      });
      const service = new ResilienceAnalyzerService(lambda, rejectingClient(() => new SQSClient({ region: 'us-east-1' })), sfn);

      const deps = [outboundDep('STEP_FUNCTIONS', 'arn:aws:states:us-east-1:123456789012:stateMachine:wf')];
      const result = await service.analyze(functionConfig(), deps);

      expect(find(result.implementedControls, 'STEP_FUNCTIONS_RETRY_CATCH')).toBeDefined();
    });

    it('reports missing when no state defines Retry or Catch', async () => {
      const lambda = mockClient(() => new LambdaClient({ region: 'us-east-1' }), () => {
        const err = new Error('none');
        err.name = 'ResourceNotFoundException';
        return Promise.reject(err);
      });
      const sfn = mockClient(() => new SFNClient({ region: 'us-east-1' }), () =>
        Promise.resolve({
          definition: JSON.stringify({ StartAt: 'A', States: { A: { Type: 'Task', Resource: 'x', End: true } } }),
        }),
      );
      const service = new ResilienceAnalyzerService(lambda, rejectingClient(() => new SQSClient({ region: 'us-east-1' })), sfn);

      const deps = [outboundDep('STEP_FUNCTIONS', 'arn:aws:states:us-east-1:123456789012:stateMachine:wf')];
      const result = await service.analyze(functionConfig(), deps);

      expect(find(result.missingControls, 'STEP_FUNCTIONS_RETRY_CATCH')).toBeDefined();
    });

    it('skips a state machine entirely when it cannot be described', async () => {
      const lambda = mockClient(() => new LambdaClient({ region: 'us-east-1' }), () => {
        const err = new Error('none');
        err.name = 'ResourceNotFoundException';
        return Promise.reject(err);
      });
      const sfn = mockClient(() => new SFNClient({ region: 'us-east-1' }), () => Promise.reject(new Error('AccessDenied')));
      const service = new ResilienceAnalyzerService(lambda, rejectingClient(() => new SQSClient({ region: 'us-east-1' })), sfn);

      const deps = [outboundDep('STEP_FUNCTIONS', 'arn:aws:states:us-east-1:123456789012:stateMachine:wf')];
      const result = await service.analyze(functionConfig(), deps);

      expect(find(result.implementedControls, 'STEP_FUNCTIONS_RETRY_CATCH')).toBeUndefined();
      expect(find(result.missingControls, 'STEP_FUNCTIONS_RETRY_CATCH')).toBeUndefined();
    });
  });

  describe('coordinator failure isolation', () => {
    it('continues with other detectors when one throws unexpectedly', async () => {
      const throwingDetector = { detect: jest.fn().mockRejectedValue(new Error('boom')) };
      const workingDetector = {
        detect: jest.fn().mockResolvedValue([
          { category: 'RESERVED_CONCURRENCY', label: 'x', scope: 'arn:x', implemented: true },
        ]),
      };
      const service = new ResilienceAnalyzerService(
        rejectingClient(() => new LambdaClient({ region: 'us-east-1' })),
        rejectingClient(() => new SQSClient({ region: 'us-east-1' })),
        rejectingClient(() => new SFNClient({ region: 'us-east-1' })),
        [throwingDetector, workingDetector],
      );

      const result = await service.analyze(functionConfig(), []);

      expect(find(result.implementedControls, 'RESERVED_CONCURRENCY')).toBeDefined();
    });
  });

  it('accepts a region with no explicit clients without throwing, for AnalysisOrchestratorService\'s per-region construction', () => {
    expect(() => new ResilienceAnalyzerService(undefined, undefined, undefined, undefined, 'sa-east-1')).not.toThrow();
  });
});
