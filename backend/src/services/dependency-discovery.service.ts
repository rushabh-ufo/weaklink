import { LambdaClient, GetPolicyCommand } from '@aws-sdk/client-lambda';
import { S3Client } from '@aws-sdk/client-s3';
import { SNSClient } from '@aws-sdk/client-sns';
import { EventBridgeClient } from '@aws-sdk/client-eventbridge';
import { APIGatewayClient } from '@aws-sdk/client-api-gateway';
import { LambdaFunctionConfig } from '../models/lambda-function.model';
import { DependencyConfidence, DependencyDiscoveryMethod, DependencyRecord } from '../models/dependency.model';
import { TriggerResolver, TriggerResolverContext, ResourcePolicyGrant } from './triggers/trigger-resolver';
import { parseResourcePolicyGrants } from './triggers/resource-policy-parser';
import { EventSourceMappingTriggerResolver } from './triggers/event-source-mapping-trigger.resolver';
import { S3TriggerResolver } from './triggers/s3-trigger.resolver';
import { SnsTriggerResolver } from './triggers/sns-trigger.resolver';
import { EventBridgeTriggerResolver } from './triggers/eventbridge-trigger.resolver';
import { ApiGatewayTriggerResolver } from './triggers/api-gateway-trigger.resolver';
import { OutboundDependencyResolver, OutboundResolverContext } from './dependencies/outbound-dependency-resolver';
import { IamPolicyDependencyResolver } from './dependencies/iam-policy-dependency.resolver';
import { EnvVarPatternDependencyResolver } from './dependencies/env-var-pattern-dependency.resolver';
import { EventInvokeConfigDependencyResolver } from './dependencies/event-invoke-config-dependency.resolver';
import { SourceCodeDependencyResolver } from './dependencies/source-code-dependency.resolver';
import { logger } from '../utils/logger';
import { targetEnvironmentCredentials } from '../utils/target-environment-credentials';

export interface DependencyDiscoveryResolvers {
  inboundResolvers?: TriggerResolver[];
  outboundResolvers?: OutboundDependencyResolver[];
  /** Defaults to a real `SourceCodeDependencyResolver`; only ever invoked when `enableSourceCodeAnalysis` is passed to `resolveDependencies`. */
  sourceCodeResolver?: OutboundDependencyResolver;
}

export interface ResolveDependenciesOptions {
  /**
   * Off by default (spec: "Source-code inspection should be optional and
   * disabled by default"). When true, additionally downloads the function's
   * deployment package and statically scans it for AWS SDK call sites — see
   * `SourceCodeDependencyResolver`.
   */
  enableSourceCodeAnalysis?: boolean;
}

/**
 * Resolves a function's dependencies in both directions:
 *
 * - INBOUND — "what invokes this function" (spec FR-DEP-1, FR-DEP-2, FR-DEP-5..8)
 *   — via a registry of per-source `TriggerResolver`s (see `./triggers/`):
 *   event source mappings (SQS, Kinesis, DynamoDB Streams, Amazon MQ, MSK)
 *   plus resource-policy-derived triggers (S3, SNS, EventBridge, API Gateway).
 * - OUTBOUND — "what this function calls" (spec FR-DEP-3, FR-DEP-4) — via a
 *   registry of `OutboundDependencyResolver`s (see `./dependencies/`):
 *   IAM execution-role policy scanning, environment variable pattern
 *   matching, the function's own configured invoke/failure destinations, and
 *   — only when explicitly requested per call — static source-code analysis.
 *
 * Both registries are pluggable — adding a new source type means writing one
 * new resolver class and appending it to the relevant array below; no other
 * code changes.
 *
 * Results from every resolver are merged and de-duplicated by
 * (direction, target type, target ARN, relationship type), unioning their
 * discovery methods. For OUTBOUND records, confidence is then recomputed from
 * the *combined* evidence — an IAM permission alone is deliberately capped at
 * LOW (a permission proves the function is *allowed* to touch a resource,
 * never that it does), while corroboration from a second, independent method
 * raises it. INBOUND records keep the HIGH confidence their resolver already
 * assigned — both inbound discovery methods are direct AWS API confirmations.
 */
export class DependencyDiscoveryService {
  private readonly lambdaClient: LambdaClient;
  private readonly inboundResolvers: TriggerResolver[];
  private readonly outboundResolvers: OutboundDependencyResolver[];
  private readonly sourceCodeResolver: OutboundDependencyResolver;

  /**
   * `region` (third parameter) selects which region every AWS SDK client
   * this instance constructs operates in — `AnalysisOrchestratorService`
   * constructs one instance per configured region (see
   * docs/analysis-orchestration.md). Ignored when an explicit `lambdaClient`
   * or `resolvers` override is supplied, which is how every existing test
   * that injects mocks keeps working unchanged.
   */
  constructor(
    lambdaClient?: LambdaClient,
    resolvers?: DependencyDiscoveryResolvers,
    region?: string,
  ) {
    this.lambdaClient = lambdaClient ?? new LambdaClient({ region, credentials: targetEnvironmentCredentials() });
    this.inboundResolvers = resolvers?.inboundResolvers ?? [
      new EventSourceMappingTriggerResolver(this.lambdaClient),
      new S3TriggerResolver(new S3Client({ region, credentials: targetEnvironmentCredentials() })),
      new SnsTriggerResolver(new SNSClient({ region, credentials: targetEnvironmentCredentials() })),
      new EventBridgeTriggerResolver(new EventBridgeClient({ region, credentials: targetEnvironmentCredentials() })),
      new ApiGatewayTriggerResolver(new APIGatewayClient({ region, credentials: targetEnvironmentCredentials() })),
      // Add new inbound source types here — implement TriggerResolver.
    ];
    this.outboundResolvers = resolvers?.outboundResolvers ?? [
      new IamPolicyDependencyResolver(),
      new EnvVarPatternDependencyResolver(),
      new EventInvokeConfigDependencyResolver(this.lambdaClient),
      // Add new always-on outbound evidence sources here — implement OutboundDependencyResolver.
      // An expensive/optional one (like source code analysis) belongs in `sourceCodeResolver` instead,
      // so it only runs when a caller explicitly opts in.
    ];
    this.sourceCodeResolver = resolvers?.sourceCodeResolver ?? new SourceCodeDependencyResolver(this.lambdaClient);
  }

  async resolveDependencies(
    functionConfig: LambdaFunctionConfig,
    options?: ResolveDependenciesOptions,
  ): Promise<DependencyRecord[]> {
    const inboundContext = await this.buildInboundContext(functionConfig);
    const outboundContext = this.buildOutboundContext(functionConfig);
    const activeOutboundResolvers = options?.enableSourceCodeAnalysis
      ? [...this.outboundResolvers, this.sourceCodeResolver]
      : this.outboundResolvers;

    const [inboundResults, outboundResults] = await Promise.all([
      Promise.all(this.inboundResolvers.map((resolver) => this.safeResolveInbound(resolver, inboundContext))),
      Promise.all(activeOutboundResolvers.map((resolver) => this.safeResolveOutbound(resolver, outboundContext))),
    ]);

    return this.mergeAndScore([...inboundResults.flat(), ...outboundResults.flat()]);
  }

  private async buildInboundContext(functionConfig: LambdaFunctionConfig): Promise<TriggerResolverContext> {
    return {
      functionArn: functionConfig.functionArn,
      functionName: functionConfig.functionName,
      policyGrants: await this.fetchResourcePolicyGrants(functionConfig.functionArn),
    };
  }

  private buildOutboundContext(functionConfig: LambdaFunctionConfig): OutboundResolverContext {
    return {
      functionArn: functionConfig.functionArn,
      functionName: functionConfig.functionName,
      executionRoleArn: functionConfig.executionRoleArn,
      environmentVariables: functionConfig.environmentVariables,
      deadLetterConfig: functionConfig.deadLetterConfig,
      codeSizeBytes: functionConfig.codeSizeBytes,
      packageType: functionConfig.packageType,
    };
  }

  private async fetchResourcePolicyGrants(functionArn: string): Promise<ResourcePolicyGrant[]> {
    try {
      const response = await this.lambdaClient.send(new GetPolicyCommand({ FunctionName: functionArn }));
      return parseResourcePolicyGrants(response.Policy);
    } catch (error) {
      if ((error as { name?: string })?.name === 'ResourceNotFoundException') {
        return []; // function has no resource-based policy at all — not an error
      }
      logger.warn('Failed to fetch resource policy for function', {
        functionArn,
        error: error instanceof Error ? error.message : String(error),
      });
      return [];
    }
  }

  private async safeResolveInbound(
    resolver: TriggerResolver,
    context: TriggerResolverContext,
  ): Promise<DependencyRecord[]> {
    try {
      return await resolver.resolveTriggers(context);
    } catch (error) {
      // One resolver failing (e.g. missing permission for one AWS service) never blocks the others.
      logger.warn('Inbound trigger resolver failed; continuing with remaining resolvers', {
        resolver: resolver.constructor.name,
        functionArn: context.functionArn,
        error: error instanceof Error ? error.message : String(error),
      });
      return [];
    }
  }

  private async safeResolveOutbound(
    resolver: OutboundDependencyResolver,
    context: OutboundResolverContext,
  ): Promise<DependencyRecord[]> {
    try {
      return await resolver.resolveDependencies(context);
    } catch (error) {
      logger.warn('Outbound dependency resolver failed; continuing with remaining resolvers', {
        resolver: resolver.constructor.name,
        functionArn: context.functionArn,
        error: error instanceof Error ? error.message : String(error),
      });
      return [];
    }
  }

  private mergeAndScore(records: DependencyRecord[]): DependencyRecord[] {
    const merged = new Map<string, DependencyRecord>();
    for (const record of records) {
      const key = `${record.direction}:${record.targetType}:${record.targetId}:${record.relationshipType ?? ''}`;
      const existing = merged.get(key);
      merged.set(
        key,
        existing
          ? {
              ...existing,
              discoveryMethods: Array.from(
                new Set([...existing.discoveryMethods, ...record.discoveryMethods]),
              ),
              metadata: { ...existing.metadata, ...record.metadata },
            }
          : { ...record, discoveryMethods: [...record.discoveryMethods] },
      );
    }

    for (const record of merged.values()) {
      if (record.direction === 'OUTBOUND_CALL') {
        record.confidence = this.computeOutboundConfidence(record.discoveryMethods);
      }
    }

    return Array.from(merged.values());
  }

  /**
   * IAM permission alone is capped at LOW — never treated as proof of usage.
   * An explicit invoke/failure destination is the strongest signal available
   * (the developer configured Lambda to call it), so it's HIGH on its own.
   * A specific resource reference in configuration or code (env var, or a
   * source-code call site) is stronger than a bare permission but still not
   * proof of runtime invocation — MEDIUM on its own, HIGH once corroborated
   * by IAM permission (or by each other).
   */
  private computeOutboundConfidence(discoveryMethods: DependencyDiscoveryMethod[]): DependencyConfidence {
    const methods = new Set(discoveryMethods);
    if (methods.has('EVENT_INVOKE_CONFIG')) {
      return 'HIGH';
    }
    const hasSpecificReference = methods.has('ENV_VAR_PATTERN') || methods.has('SOURCE_CODE');
    if (hasSpecificReference && methods.has('IAM_PERMISSION')) {
      return 'HIGH';
    }
    if (methods.has('ENV_VAR_PATTERN') && methods.has('SOURCE_CODE')) {
      return 'HIGH';
    }
    if (hasSpecificReference) {
      return 'MEDIUM';
    }
    return 'LOW';
  }
}
