import { DynamoDBClient } from '@aws-sdk/client-dynamodb';
import {
  DynamoDBDocumentClient,
  GetCommand,
  PutCommand,
  QueryCommand,
  type QueryCommandInput,
} from '@aws-sdk/lib-dynamodb';
import { AnalysisJob, FunctionAnalysisResult, FunctionRiskSummary } from '../models/analysis.model';
import { DependencyGraph } from '../models/dependency-graph.model';
import { loadConfig } from '../config/application-config';

const ACCOUNT_HISTORY_INDEX = 'GSI2';

/**
 * The document client every repository write goes through. Models use
 * optional fields freely (`options.lookbackDays`, `scope`, metrics a
 * function didn't report…), and request validation produces objects like
 * `{ lookbackDays: undefined, demo: true }`. By default the marshaller
 * rejects any `undefined` value ("Pass options.removeUndefinedValues=true…"),
 * which failed every POST /analysis that sent `options`. Dropping them stores
 * exactly what a missing optional field means.
 */
export function createDocumentClient(client: DynamoDBClient = new DynamoDBClient({})): DynamoDBDocumentClient {
  return DynamoDBDocumentClient.from(client, {
    marshallOptions: { removeUndefinedValues: true },
  });
}

export interface Page<T> {
  items: T[];
  /** Present only when there are more results — pass back as `cursor` to continue. */
  nextCursor?: string;
}

export interface ListAnalysisJobsOptions {
  /** Caps the number of items read/returned per call — always a bounded Query, never an unbounded one. */
  limit?: number;
  /** From a previous call's `nextCursor`. */
  cursor?: string;
}

/**
 * Data access for one analysis: the `AnalysisJob` record plus, once
 * `AnalysisOrchestratorService` has run, each function's
 * `FunctionAnalysisResult` (Lambda metadata, dependencies, metrics, risk
 * score, and AI recommendations, all together — docs/design/DESIGN.md §6.1's rationale
 * for one item per function: everything a "function detail" read needs is
 * co-located, so that read is a single `GetItem`) and the account-wide
 * `DependencyGraph`.
 *
 * Storage layout — every access pattern below is a `GetItem` or a `Query`
 * against an exact partition key; nothing here ever issues a `Scan`:
 *
 * | Item | pk | sk | Access pattern served |
 * |---|---|---|---|
 * | Scan job | `ACCOUNT#<accountId>` | `SCAN#<analysisId>` | `getAnalysisJob` — direct `GetItem` by id |
 * | Scan job (GSI2 `ACCOUNT_HISTORY_INDEX`) | `ACCOUNT#<accountId>` | `SCAN#<createdAt>#<analysisId>` | `listAnalysisJobs` / `getLatestAnalysisJob` — time-ordered `Query`, newest first |
 * | Function analysis | `SCAN#<analysisId>` | `FUNCTION#<functionArn>` | `getFunctionAnalysisResult` (`GetItem`, one function's detail), `getFunctionAnalysisResults`/`getRiskSummaries` (`Query`, every function in the analysis) |
 * | Dependency graph | `SCAN#<analysisId>` | `GRAPH` | `getDependencyGraph` — direct `GetItem` |
 *
 * See docs/persistence.md for the full design rationale.
 */
export class AnalysisRepository {
  private readonly client: DynamoDBDocumentClient;
  private readonly tableName: string;

  constructor(client?: DynamoDBDocumentClient) {
    this.tableName = loadConfig().tableName;
    this.client = client ?? createDocumentClient();
  }

  private static jobKey(accountId: string, analysisId: string) {
    return {
      pk: `ACCOUNT#${accountId}`,
      sk: `SCAN#${analysisId}`,
    };
  }

  /** GSI2 key — ISO 8601 `createdAt` sorts lexicographically in chronological order; the `analysisId` suffix disambiguates same-millisecond scans. */
  private static jobHistoryKey(accountId: string, createdAt: string, analysisId: string) {
    return {
      gsi2pk: `ACCOUNT#${accountId}`,
      gsi2sk: `SCAN#${createdAt}#${analysisId}`,
    };
  }

  private static functionResultKey(analysisId: string, functionArn: string) {
    return {
      pk: `SCAN#${analysisId}`,
      sk: `FUNCTION#${functionArn}`,
    };
  }

  private static graphKey(analysisId: string) {
    return {
      pk: `SCAN#${analysisId}`,
      sk: 'GRAPH',
    };
  }

  async putAnalysisJob(job: AnalysisJob): Promise<void> {
    await this.client.send(
      new PutCommand({
        TableName: this.tableName,
        Item: {
          ...AnalysisRepository.jobKey(job.accountId, job.analysisId),
          ...AnalysisRepository.jobHistoryKey(job.accountId, job.createdAt, job.analysisId),
          ...job,
        },
      }),
    );
  }

  /** O(1) — a direct `GetItem` by the analysis's own id, never a `Query`/`Scan`. */
  async getAnalysisJob(accountId: string, analysisId: string): Promise<AnalysisJob | undefined> {
    const result = await this.client.send(
      new GetCommand({
        TableName: this.tableName,
        Key: AnalysisRepository.jobKey(accountId, analysisId),
      }),
    );
    return result.Item as AnalysisJob | undefined;
  }

  /**
   * Lists past scans for one account (across whichever regions each scan
   * itself covered — a scan's own `regions` list is a property of the job,
   * not part of its key), most-recent-first, via GSI2 — bounded by
   * `options.limit` (defaults to 25) and paginated via
   * `options.cursor`/`Page.nextCursor` rather than reading the whole
   * partition on every call, however many analyses have accumulated for
   * this account over time.
   */
  async listAnalysisJobs(accountId: string, options?: ListAnalysisJobsOptions): Promise<Page<AnalysisJob>> {
    const result = await this.client.send(
      new QueryCommand({
        TableName: this.tableName,
        IndexName: ACCOUNT_HISTORY_INDEX,
        KeyConditionExpression: 'gsi2pk = :pk AND begins_with(gsi2sk, :prefix)',
        ExpressionAttributeValues: {
          ':pk': `ACCOUNT#${accountId}`,
          ':prefix': 'SCAN#',
        },
        ScanIndexForward: false, // newest first
        Limit: options?.limit ?? DEFAULT_PAGE_SIZE,
        ExclusiveStartKey: decodeCursor(options?.cursor),
      }),
    );
    return {
      items: (result.Items as AnalysisJob[]) ?? [],
      nextCursor: encodeCursor(result.LastEvaluatedKey),
    };
  }

  /** The single most recent scan for one account — `Query` with `Limit: 1` on GSI2, never a full listing. */
  async getLatestAnalysisJob(accountId: string): Promise<AnalysisJob | undefined> {
    const result = await this.client.send(
      new QueryCommand({
        TableName: this.tableName,
        IndexName: ACCOUNT_HISTORY_INDEX,
        KeyConditionExpression: 'gsi2pk = :pk AND begins_with(gsi2sk, :prefix)',
        ExpressionAttributeValues: {
          ':pk': `ACCOUNT#${accountId}`,
          ':prefix': 'SCAN#',
        },
        ScanIndexForward: false,
        Limit: 1,
      }),
    );
    return (result.Items as AnalysisJob[] | undefined)?.[0];
  }

  async putFunctionAnalysisResult(analysisId: string, result: FunctionAnalysisResult): Promise<void> {
    await this.client.send(
      new PutCommand({
        TableName: this.tableName,
        Item: {
          ...AnalysisRepository.functionResultKey(analysisId, result.functionArn),
          ...result,
        },
      }),
    );
  }

  /** O(1) — "retrieve individual Lambda details": a direct `GetItem` by (analysisId, functionArn), never a `Query` over every function. */
  async getFunctionAnalysisResult(analysisId: string, functionArn: string): Promise<FunctionAnalysisResult | undefined> {
    const result = await this.client.send(
      new GetCommand({
        TableName: this.tableName,
        Key: AnalysisRepository.functionResultKey(analysisId, functionArn),
      }),
    );
    return result.Item as FunctionAnalysisResult | undefined;
  }

  /** Every function's full result for one analysis — one `Query` against the analysis's own partition. */
  async getFunctionAnalysisResults(analysisId: string): Promise<FunctionAnalysisResult[]> {
    const result = await this.client.send(this.functionsQueryCommand(analysisId));
    return (result.Items as FunctionAnalysisResult[]) ?? [];
  }

  /**
   * "Get all Lambda risks" — the same single-partition `Query` as
   * `getFunctionAnalysisResults`, but with a `ProjectionExpression` limited
   * to the risk-summary fields, so listing every function's risk for an
   * analysis reads and returns only what that view needs rather than each
   * function's full config/dependencies/AI analysis. Functions with no risk
   * score yet (`analysisStatus: 'FAILED'`) are omitted — there's nothing to
   * summarize for them.
   */
  async getRiskSummaries(analysisId: string): Promise<FunctionRiskSummary[]> {
    const command = this.functionsQueryCommand(analysisId, {
      projectionExpression: 'functionArn, functionName, #risk.overallRiskScore, #risk.riskLevel',
      expressionAttributeNames: { '#risk': 'risk' },
    });
    const result = await this.client.send(command);
    const items = (result.Items ?? []) as Array<{
      functionArn: string;
      functionName: string;
      risk?: { overallRiskScore: number; riskLevel: FunctionRiskSummary['riskTier'] };
    }>;
    return items
      .filter((item): item is typeof item & { risk: NonNullable<typeof item.risk> } => item.risk !== undefined)
      .map((item) => ({
        functionArn: item.functionArn,
        functionName: item.functionName,
        riskTier: item.risk.riskLevel,
        riskScore: item.risk.overallRiskScore,
      }));
  }

  private functionsQueryCommand(
    analysisId: string,
    options?: { projectionExpression?: string; expressionAttributeNames?: Record<string, string> },
  ): QueryCommand {
    const input: QueryCommandInput = {
      TableName: this.tableName,
      KeyConditionExpression: 'pk = :pk AND begins_with(sk, :prefix)',
      ExpressionAttributeValues: {
        ':pk': `SCAN#${analysisId}`,
        ':prefix': 'FUNCTION#',
      },
      ...(options?.projectionExpression ? { ProjectionExpression: options.projectionExpression } : {}),
      ...(options?.expressionAttributeNames ? { ExpressionAttributeNames: options.expressionAttributeNames } : {}),
    };
    return new QueryCommand(input);
  }

  async putDependencyGraph(analysisId: string, graph: DependencyGraph): Promise<void> {
    await this.client.send(
      new PutCommand({
        TableName: this.tableName,
        Item: {
          ...AnalysisRepository.graphKey(analysisId),
          ...graph,
        },
      }),
    );
  }

  /** O(1) — a direct `GetItem`; `undefined` means the graph hasn't been built yet (analysis still running, or not yet reached that stage). */
  async getDependencyGraph(analysisId: string): Promise<DependencyGraph | undefined> {
    const result = await this.client.send(
      new GetCommand({
        TableName: this.tableName,
        Key: AnalysisRepository.graphKey(analysisId),
      }),
    );
    return result.Item as DependencyGraph | undefined;
  }
}

const DEFAULT_PAGE_SIZE = 25;

/** Opaque, round-trippable encoding of a DynamoDB `LastEvaluatedKey`/`ExclusiveStartKey` for HTTP-facing cursor pagination. */
function encodeCursor(key: Record<string, unknown> | undefined): string | undefined {
  return key ? Buffer.from(JSON.stringify(key), 'utf-8').toString('base64url') : undefined;
}

function decodeCursor(cursor: string | undefined): Record<string, unknown> | undefined {
  if (!cursor) {
    return undefined;
  }
  try {
    return JSON.parse(Buffer.from(cursor, 'base64url').toString('utf-8'));
  } catch {
    return undefined; // an invalid/tampered cursor is treated as "start from the beginning", not an error
  }
}
