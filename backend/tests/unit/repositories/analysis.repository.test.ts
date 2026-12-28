import { DynamoDBClient } from '@aws-sdk/client-dynamodb';
import { DynamoDBDocumentClient, GetCommand, PutCommand, QueryCommand } from '@aws-sdk/lib-dynamodb';
import { AnalysisRepository, createDocumentClient } from '../../../src/repositories/analysis.repository';
import { AnalysisJob, FunctionAnalysisResult } from '../../../src/models/analysis.model';
import { DependencyGraph } from '../../../src/models/dependency-graph.model';
import { LambdaFunctionConfig } from '../../../src/models/lambda-function.model';

process.env.TABLE_NAME = 'weaklink-analysis-local';

function mockDocClient(sendImpl: (command: unknown) => unknown) {
  const client = DynamoDBDocumentClient.from(new DynamoDBClient({ region: 'us-east-1' }));
  jest.spyOn(client, 'send').mockImplementation(sendImpl as never);
  return client;
}

function job(overrides: Partial<AnalysisJob> = {}): AnalysisJob {
  return {
    analysisId: 'analysis-1',
    accountId: '123456789012',
    regions: ['us-east-1'],
    status: 'PENDING',
    totalFunctions: 0,
    completedCount: 0,
    failedCount: 0,
    createdAt: '2026-01-01T00:00:00.000Z',
    updatedAt: '2026-01-01T00:00:00.000Z',
    ...overrides,
  };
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

function functionResult(overrides: Partial<FunctionAnalysisResult> = {}): FunctionAnalysisResult {
  return {
    analysisId: 'analysis-1',
    functionArn: 'arn:aws:lambda:us-east-1:123456789012:function:my-fn',
    functionName: 'my-fn',
    config: functionConfig(),
    dependencies: [],
    analysisStatus: 'COMPLETE',
    ...overrides,
  };
}

describe('AnalysisRepository', () => {
  describe('putAnalysisJob', () => {
    it('writes the direct-lookup key and the GSI2 time-ordered key together', async () => {
      let captured: PutCommand | undefined;
      const client = mockDocClient((command) => {
        captured = command as PutCommand;
        return Promise.resolve({});
      });
      const repo = new AnalysisRepository(client);

      await repo.putAnalysisJob(job());

      expect(captured).toBeInstanceOf(PutCommand);
      const item = captured!.input.Item as Record<string, unknown>;
      expect(item.pk).toBe('ACCOUNT#123456789012');
      expect(item.sk).toBe('SCAN#analysis-1');
      expect(item.gsi2pk).toBe('ACCOUNT#123456789012');
      expect(item.gsi2sk).toBe('SCAN#2026-01-01T00:00:00.000Z#analysis-1');
      expect(item.analysisId).toBe('analysis-1');
    });
  });

  describe('getAnalysisJob', () => {
    it('issues a direct GetItem by (accountId, analysisId) — never a Query or Scan', async () => {
      let captured: GetCommand | undefined;
      const client = mockDocClient((command) => {
        captured = command as GetCommand;
        return Promise.resolve({ Item: job() });
      });
      const repo = new AnalysisRepository(client);

      const result = await repo.getAnalysisJob('123456789012', 'analysis-1');

      expect(captured).toBeInstanceOf(GetCommand);
      expect(captured!.input.Key).toEqual({ pk: 'ACCOUNT#123456789012', sk: 'SCAN#analysis-1' });
      expect(result?.analysisId).toBe('analysis-1');
    });

    it('returns undefined when no item exists', async () => {
      const client = mockDocClient(() => Promise.resolve({}));
      const repo = new AnalysisRepository(client);

      const result = await repo.getAnalysisJob('123456789012', 'missing');

      expect(result).toBeUndefined();
    });
  });

  describe('listAnalysisJobs', () => {
    it('queries GSI2 (never the base table), newest first, bounded by a default limit', async () => {
      let captured: QueryCommand | undefined;
      const client = mockDocClient((command) => {
        captured = command as QueryCommand;
        return Promise.resolve({ Items: [job({ analysisId: 'a2' }), job({ analysisId: 'a1' })] });
      });
      const repo = new AnalysisRepository(client);

      const page = await repo.listAnalysisJobs('123456789012');

      expect(captured).toBeInstanceOf(QueryCommand);
      expect(captured!.input.IndexName).toBe('GSI2');
      expect(captured!.input.KeyConditionExpression).toBe('gsi2pk = :pk AND begins_with(gsi2sk, :prefix)');
      expect(captured!.input.ExpressionAttributeValues).toEqual({
        ':pk': 'ACCOUNT#123456789012',
        ':prefix': 'SCAN#',
      });
      expect(captured!.input.ScanIndexForward).toBe(false);
      expect(captured!.input.Limit).toBe(25);
      expect(page.items.map((j) => j.analysisId)).toEqual(['a2', 'a1']);
      expect(page.nextCursor).toBeUndefined();
    });

    it('honors a custom limit and round-trips a pagination cursor from LastEvaluatedKey', async () => {
      let firstCall: QueryCommand | undefined;
      let secondCall: QueryCommand | undefined;
      let calls = 0;
      const lastEvaluatedKey = { pk: 'x', sk: 'y', gsi2pk: 'x', gsi2sk: 'z' };
      const client = mockDocClient((command) => {
        calls++;
        if (calls === 1) {
          firstCall = command as QueryCommand;
          return Promise.resolve({ Items: [job()], LastEvaluatedKey: lastEvaluatedKey });
        }
        secondCall = command as QueryCommand;
        return Promise.resolve({ Items: [] });
      });
      const repo = new AnalysisRepository(client);

      const page1 = await repo.listAnalysisJobs('123456789012', { limit: 5 });
      expect(firstCall!.input.Limit).toBe(5);
      expect(page1.nextCursor).toBeDefined();

      await repo.listAnalysisJobs('123456789012', { cursor: page1.nextCursor });
      expect(secondCall!.input.ExclusiveStartKey).toEqual(lastEvaluatedKey);
    });

    it('treats an invalid cursor as "start from the beginning" rather than throwing', async () => {
      let captured: QueryCommand | undefined;
      const client = mockDocClient((command) => {
        captured = command as QueryCommand;
        return Promise.resolve({ Items: [] });
      });
      const repo = new AnalysisRepository(client);

      await expect(repo.listAnalysisJobs('123456789012', { cursor: 'not-a-real-cursor' })).resolves.toEqual({
        items: [],
      });
      expect(captured!.input.ExclusiveStartKey).toBeUndefined();
    });
  });

  describe('getLatestAnalysisJob', () => {
    it('queries GSI2 with Limit 1 and ScanIndexForward false rather than reading the whole partition', async () => {
      let captured: QueryCommand | undefined;
      const client = mockDocClient((command) => {
        captured = command as QueryCommand;
        return Promise.resolve({ Items: [job({ analysisId: 'newest' })] });
      });
      const repo = new AnalysisRepository(client);

      const result = await repo.getLatestAnalysisJob('123456789012');

      expect(captured!.input.IndexName).toBe('GSI2');
      expect(captured!.input.Limit).toBe(1);
      expect(captured!.input.ScanIndexForward).toBe(false);
      expect(result?.analysisId).toBe('newest');
    });

    it('returns undefined when the account has no analyses', async () => {
      const client = mockDocClient(() => Promise.resolve({ Items: [] }));
      const repo = new AnalysisRepository(client);

      const result = await repo.getLatestAnalysisJob('123456789012');

      expect(result).toBeUndefined();
    });
  });

  describe('putFunctionAnalysisResult / getFunctionAnalysisResult', () => {
    it('writes under the analysis partition, keyed by functionArn', async () => {
      let captured: PutCommand | undefined;
      const client = mockDocClient((command) => {
        captured = command as PutCommand;
        return Promise.resolve({});
      });
      const repo = new AnalysisRepository(client);

      await repo.putFunctionAnalysisResult('analysis-1', functionResult());

      const item = captured!.input.Item as Record<string, unknown>;
      expect(item.pk).toBe('SCAN#analysis-1');
      expect(item.sk).toBe('FUNCTION#arn:aws:lambda:us-east-1:123456789012:function:my-fn');
    });

    it('retrieves one function\'s detail via a direct GetItem — never a Query over every function', async () => {
      let captured: GetCommand | undefined;
      const client = mockDocClient((command) => {
        captured = command as GetCommand;
        return Promise.resolve({ Item: functionResult() });
      });
      const repo = new AnalysisRepository(client);

      const result = await repo.getFunctionAnalysisResult(
        'analysis-1',
        'arn:aws:lambda:us-east-1:123456789012:function:my-fn',
      );

      expect(captured).toBeInstanceOf(GetCommand);
      expect(captured!.input.Key).toEqual({
        pk: 'SCAN#analysis-1',
        sk: 'FUNCTION#arn:aws:lambda:us-east-1:123456789012:function:my-fn',
      });
      expect(result?.functionName).toBe('my-fn');
    });
  });

  describe('getFunctionAnalysisResults', () => {
    it('queries every function in one analysis via a single partition Query', async () => {
      let captured: QueryCommand | undefined;
      const client = mockDocClient((command) => {
        captured = command as QueryCommand;
        return Promise.resolve({ Items: [functionResult(), functionResult({ functionArn: 'arn:...:fn-2', functionName: 'fn-2' })] });
      });
      const repo = new AnalysisRepository(client);

      const results = await repo.getFunctionAnalysisResults('analysis-1');

      expect(captured!.input.KeyConditionExpression).toBe('pk = :pk AND begins_with(sk, :prefix)');
      expect(captured!.input.ExpressionAttributeValues).toEqual({ ':pk': 'SCAN#analysis-1', ':prefix': 'FUNCTION#' });
      expect(captured!.input.ProjectionExpression).toBeUndefined();
      expect(results).toHaveLength(2);
    });
  });

  describe('getRiskSummaries', () => {
    it('projects only the risk-summary fields via the same single-partition Query', async () => {
      let captured: QueryCommand | undefined;
      const client = mockDocClient((command) => {
        captured = command as QueryCommand;
        return Promise.resolve({
          Items: [
            { functionArn: 'arn:...:fn-1', functionName: 'fn-1', risk: { overallRiskScore: 78, riskLevel: 'HIGH' } },
            { functionArn: 'arn:...:fn-2', functionName: 'fn-2' }, // FAILED — no risk
          ],
        });
      });
      const repo = new AnalysisRepository(client);

      const summaries = await repo.getRiskSummaries('analysis-1');

      expect(captured!.input.ProjectionExpression).toBe('functionArn, functionName, #risk.overallRiskScore, #risk.riskLevel');
      expect(captured!.input.ExpressionAttributeNames).toEqual({ '#risk': 'risk' });
      expect(summaries).toEqual([{ functionArn: 'arn:...:fn-1', functionName: 'fn-1', riskTier: 'HIGH', riskScore: 78 }]);
    });
  });

  describe('putDependencyGraph / getDependencyGraph', () => {
    const graph: DependencyGraph = { analysisId: 'analysis-1', nodes: [], edges: [] };

    it('stores and retrieves the graph via a fixed sort key, both as direct item operations', async () => {
      let putCaptured: PutCommand | undefined;
      const putClient = mockDocClient((command) => {
        putCaptured = command as PutCommand;
        return Promise.resolve({});
      });
      await new AnalysisRepository(putClient).putDependencyGraph('analysis-1', graph);
      const item = putCaptured!.input.Item as Record<string, unknown>;
      expect(item.pk).toBe('SCAN#analysis-1');
      expect(item.sk).toBe('GRAPH');

      let getCaptured: GetCommand | undefined;
      const getClient = mockDocClient((command) => {
        getCaptured = command as GetCommand;
        return Promise.resolve({ Item: graph });
      });
      const result = await new AnalysisRepository(getClient).getDependencyGraph('analysis-1');
      expect(getCaptured).toBeInstanceOf(GetCommand);
      expect(getCaptured!.input.Key).toEqual({ pk: 'SCAN#analysis-1', sk: 'GRAPH' });
      expect(result).toEqual(graph);
    });

    it('returns undefined when no graph has been built yet', async () => {
      const client = mockDocClient(() => Promise.resolve({}));
      const result = await new AnalysisRepository(client).getDependencyGraph('analysis-1');
      expect(result).toBeUndefined();
    });
  });

  describe('no operation ever issues a Scan', () => {
    it('only ever sends GetCommand, PutCommand, or QueryCommand', async () => {
      const sentCommands: unknown[] = [];
      const client = mockDocClient((command) => {
        sentCommands.push(command);
        return Promise.resolve({ Items: [], Item: undefined });
      });
      const repo = new AnalysisRepository(client);

      await repo.putAnalysisJob(job());
      await repo.getAnalysisJob('123456789012', 'analysis-1');
      await repo.listAnalysisJobs('123456789012');
      await repo.getLatestAnalysisJob('123456789012');
      await repo.putFunctionAnalysisResult('analysis-1', functionResult());
      await repo.getFunctionAnalysisResult('analysis-1', 'arn:...:fn');
      await repo.getFunctionAnalysisResults('analysis-1');
      await repo.getRiskSummaries('analysis-1');
      await repo.putDependencyGraph('analysis-1', { analysisId: 'analysis-1', nodes: [], edges: [] });
      await repo.getDependencyGraph('analysis-1');

      expect(sentCommands.length).toBeGreaterThan(0);
      for (const command of sentCommands) {
        const isKnownCommand = command instanceof GetCommand || command instanceof PutCommand || command instanceof QueryCommand;
        expect(isKnownCommand).toBe(true);
      }
    });
  });
});

// The tests above mock `send`, which skips the document client's
// marshalling. This one runs it for real and only stops the request before it
// leaves the process, so it catches marshalling errors such as undefined
// values in a job's options.
describe('createDocumentClient marshalling', () => {
  function capturingClient() {
    const captured: Array<Record<string, unknown>> = [];
    const client = createDocumentClient(
      new DynamoDBClient({ region: 'us-east-1', credentials: { accessKeyId: 'test', secretAccessKey: 'test' } }),
    );
    client.middlewareStack.add(
      () => async (args) => {
        captured.push(args.input as Record<string, unknown>);
        return { output: { $metadata: {} } as never, response: {} };
      },
      { step: 'build', name: 'captureMarshalledInput' },
    );
    return { client, captured };
  }

  it('stores a job whose options contain undefined fields, dropping them', async () => {
    const { client, captured } = capturingClient();
    const repository = new AnalysisRepository(client);

    await expect(
      repository.putAnalysisJob(
        job({
          scope: undefined,
          options: { demo: true, lookbackDays: undefined, includeUnredactedEnvVars: undefined },
        }),
      ),
    ).resolves.not.toThrow();

    const item = captured[0].Item as Record<string, { M?: Record<string, unknown> }>;
    expect(item.options.M).toEqual({ demo: { BOOL: true } });
    expect(item).not.toHaveProperty('scope');
  });
});
