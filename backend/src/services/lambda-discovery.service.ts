import {
  LambdaClient,
  GetFunctionCommand,
  paginateListFunctions,
  type FunctionConfiguration,
  type GetFunctionCommandOutput,
} from '@aws-sdk/client-lambda';
import {
  LambdaArchitecture,
  LambdaFunctionConfig,
  LambdaPackageType,
} from '../models/lambda-function.model';
import { AnalysisScope } from '../models/analysis.model';
import { redactEnvironmentVariables } from '../utils/env-redaction';
import { logger } from '../utils/logger';
import { targetEnvironmentCredentials } from '../utils/target-environment-credentials';

const LIST_FUNCTIONS_PAGE_SIZE = 50;
const DETAIL_FETCH_CONCURRENCY = 8;

export interface DiscoverFunctionsOptions {
  /** Opt-in escape hatch for FR-CFG-3 / NFR-SEC-1 — defaults to redacting secret-like env vars. */
  includeUnredactedEnvVars?: boolean;
}

/**
 * Discovers Lambda functions in one AWS region and fetches their
 * configuration (spec FR-DISC-1..3, FR-CFG-1..10). Calls into the account
 * being analyzed, so it uses the target-environment credentials (assumed
 * role, when configured) rather than the calling Lambda's own execution-role
 * credentials — see `utils/target-environment-credentials.ts` and
 * docs/infrastructure.md.
 *
 * `region` (constructor's second parameter) is which region this instance
 * discovers — `AnalysisOrchestratorService` constructs one instance per
 * configured region (see docs/analysis-orchestration.md's multi-region
 * loop); omitted, the client falls back to the AWS SDK's own default region
 * resolution, same as before multi-region support existed. Ignored (and
 * unnecessary) when an explicit `client` is supplied, since the client's own
 * region is already fixed at that point — that's how every existing test
 * that injects a mock client keeps working unchanged.
 */
export class LambdaDiscoveryService {
  private readonly client: LambdaClient;

  constructor(client?: LambdaClient, region?: string) {
    this.client = client ?? new LambdaClient({ region, credentials: targetEnvironmentCredentials() });
  }

  async discoverFunctions(
    scope?: AnalysisScope,
    options?: DiscoverFunctionsOptions,
  ): Promise<LambdaFunctionConfig[]> {
    const summaries = await this.listAllFunctionSummaries();
    const preFiltered = this.filterByArnOrNamePrefix(summaries, scope);

    const detailed = await this.mapWithConcurrency(preFiltered, DETAIL_FETCH_CONCURRENCY, (summary) =>
      this.fetchFunctionDetail(summary, options),
    );

    const discovered = detailed.filter((fn): fn is LambdaFunctionConfig => fn !== undefined);
    return this.filterByTags(discovered, scope);
  }

  /** Handles pagination transparently (spec FR-DISC-1/FR-DISC-3) via the SDK's built-in paginator. */
  private async listAllFunctionSummaries(): Promise<FunctionConfiguration[]> {
    const summaries: FunctionConfiguration[] = [];
    const pages = paginateListFunctions({ client: this.client, pageSize: LIST_FUNCTIONS_PAGE_SIZE }, {});
    for await (const page of pages) {
      summaries.push(...(page.Functions ?? []));
    }
    return summaries;
  }

  private filterByArnOrNamePrefix(
    summaries: FunctionConfiguration[],
    scope?: AnalysisScope,
  ): FunctionConfiguration[] {
    let filtered = summaries;

    if (scope?.functionArns?.length) {
      const requestedArns = new Set(scope.functionArns);
      filtered = filtered.filter((fn) => fn.FunctionArn && requestedArns.has(fn.FunctionArn));
    }

    if (scope?.namePrefix) {
      const prefix = scope.namePrefix;
      filtered = filtered.filter((fn) => fn.FunctionName?.startsWith(prefix));
    }

    return filtered;
  }

  private filterByTags(functions: LambdaFunctionConfig[], scope?: AnalysisScope): LambdaFunctionConfig[] {
    const requiredTags = Object.entries(scope?.tags ?? {});
    if (requiredTags.length === 0) {
      return functions;
    }
    return functions.filter((fn) => requiredTags.every(([key, value]) => fn.tags[key] === value));
  }

  private async fetchFunctionDetail(
    summary: FunctionConfiguration,
    options?: DiscoverFunctionsOptions,
  ): Promise<LambdaFunctionConfig | undefined> {
    const identifier = summary.FunctionArn ?? summary.FunctionName;
    if (!identifier) {
      return undefined;
    }

    try {
      const detail = await this.client.send(new GetFunctionCommand({ FunctionName: identifier }));
      return this.toLambdaFunctionConfig(detail.Configuration ?? summary, detail, options);
    } catch (error) {
      // One function's failure never aborts discovery of the rest (spec FR-OPS-4).
      logger.warn('Skipping function — failed to fetch its configuration', {
        function: identifier,
        error: error instanceof Error ? error.message : String(error),
      });
      return undefined;
    }
  }

  private toLambdaFunctionConfig(
    config: FunctionConfiguration,
    detail: Pick<GetFunctionCommandOutput, 'Concurrency' | 'Tags'>,
    options?: DiscoverFunctionsOptions,
  ): LambdaFunctionConfig {
    const vpcConfig = config.VpcConfig?.VpcId
      ? {
          vpcId: config.VpcConfig.VpcId,
          subnetIds: config.VpcConfig.SubnetIds ?? [],
          securityGroupIds: config.VpcConfig.SecurityGroupIds ?? [],
        }
      : undefined;

    const deadLetterConfig = config.DeadLetterConfig?.TargetArn
      ? { targetArn: config.DeadLetterConfig.TargetArn }
      : undefined;

    return {
      functionName: config.FunctionName ?? '',
      functionArn: config.FunctionArn ?? '',
      runtime: config.Runtime ?? 'unknown',
      memorySizeMb: config.MemorySize ?? 0,
      timeoutSeconds: config.Timeout ?? 0,
      lastModified: config.LastModified ?? '',
      architectures: (config.Architectures?.length ? config.Architectures : ['x86_64']) as LambdaArchitecture[],
      executionRoleArn: config.Role ?? '',
      handler: config.Handler,
      codeSizeBytes: config.CodeSize ?? 0,
      packageType: (config.PackageType ?? 'Zip') as LambdaPackageType,
      environmentVariables: redactEnvironmentVariables(
        config.Environment?.Variables,
        options?.includeUnredactedEnvVars,
      ),
      vpcConfig,
      layerArns: (config.Layers ?? [])
        .map((layer) => layer.Arn)
        .filter((arn): arn is string => Boolean(arn)),
      reservedConcurrency: detail.Concurrency?.ReservedConcurrentExecutions,
      deadLetterConfig,
      fileSystemConfigs: (config.FileSystemConfigs ?? []).map((fsConfig) => ({
        arn: fsConfig.Arn ?? '',
        localMountPath: fsConfig.LocalMountPath ?? '',
      })),
      tags: detail.Tags ?? {},
    };
  }

  /** Bounds parallel GetFunction calls to stay well under Lambda API rate limits (see docs/architecture.md §12). */
  private async mapWithConcurrency<T, R>(
    items: T[],
    limit: number,
    fn: (item: T) => Promise<R>,
  ): Promise<R[]> {
    const results: R[] = new Array(items.length);
    let cursor = 0;
    const workerCount = Math.max(1, Math.min(limit, items.length));

    const workers = Array.from({ length: workerCount }, async () => {
      while (cursor < items.length) {
        const current = cursor++;
        results[current] = await fn(items[current]);
      }
    });

    await Promise.all(workers);
    return results;
  }
}
