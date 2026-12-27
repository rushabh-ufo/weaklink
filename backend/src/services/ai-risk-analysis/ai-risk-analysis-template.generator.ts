import { DependencyRecord } from '../../models/dependency.model';
import { DependencyHealthSnapshot } from '../../models/dependency-health.model';
import { RiskFactor } from '../../models/risk-result.model';
import { RiskScoringModel } from '../../models/risk-scoring-config.model';
import { RISK_SCORING_MODEL_V1 } from '../../config/risk-scoring-model';
import { classifyRiskTier } from '../risk-scoring/classify-risk-tier';
import { SYNCHRONOUS_TARGET_TYPES } from '../risk-engine.service';
import { AiRiskAnalysisContext } from './ai-risk-analysis-context';
import { ParsedNarrativeAnalysis } from './ai-risk-analysis-response.parser';
import { AiFailureScenario, AiRecommendation, RecommendationSeverity, SuggestedAwsService } from '../../models/ai-risk-analysis.model';

function outboundOf(deps: DependencyRecord[]): DependencyRecord[] {
  return deps.filter((d) => d.direction === 'OUTBOUND_CALL');
}

function inboundOf(deps: DependencyRecord[]): DependencyRecord[] {
  return deps.filter((d) => d.direction === 'INBOUND_TRIGGER');
}

function describeDep(d: DependencyRecord): string {
  return `${d.targetType} ${d.targetId}`;
}

/**
 * A recommendation's severity is computed the same way the risk engine
 * classifies its own overall score — via `classifyRiskTier` against the
 * same tier boundaries — applied to this one factor's own
 * percentage-of-its-max, rather than the function's overall score. This
 * keeps "how bad is the specific problem this recommendation fixes"
 * consistent with, but independent of, the function's overall risk tier.
 */
function severityForFactor(factor: RiskFactor, model: RiskScoringModel): RecommendationSeverity {
  const pct = factor.maxContribution > 0 ? Math.round((factor.weightedContribution / factor.maxContribution) * 100) : 0;
  return classifyRiskTier(Math.max(0, Math.min(100, pct)), model.tierThresholds);
}

function findUnhealthyDependencyIds(dependencyHealth: DependencyHealthSnapshot[], model: RiskScoringModel): string[] {
  const thresholds = model.weights.dependencyHealth.unhealthyThresholds;
  return dependencyHealth
    .filter((snapshot) =>
      snapshot.metrics.some((m) => {
        const threshold = thresholds[m.name];
        return m.status === 'OK' && m.value !== null && threshold !== undefined && m.value >= threshold;
      }),
    )
    .map((snapshot) => snapshot.targetId);
}

/**
 * Deterministic, rule-based stand-in for the AI narrative — used whenever
 * Bedrock is disabled, unreachable, throttled, or returns an unusable
 * response, so this component always produces a grounded, specific analysis
 * (matching every other discovery/scoring module's "never block the
 * pipeline on an unavailable enrichment" rule — spec FR-OPS-4). It reuses
 * each factor's own `explanation` text (already written by
 * `RiskEngineService`) rather than re-deriving prose, and grounds every
 * recommendation's `affectedDependency` in the actual dependencies/config
 * passed in — falling back to the function's own ARN only when a
 * recommendation is genuinely about the function's own configuration
 * rather than an external dependency.
 */
export function buildTemplateAnalysis(
  ctx: AiRiskAnalysisContext,
  model: RiskScoringModel = RISK_SCORING_MODEL_V1,
): ParsedNarrativeAnalysis {
  const { functionConfig, dependencies, dependencyHealth, resilience, risk } = ctx;
  const outbound = outboundOf(dependencies);
  const inbound = inboundOf(dependencies);
  const selfArn = functionConfig.functionArn;

  const summary = buildSummary(functionConfig.functionName, risk.overallRiskScore, risk.riskLevel, risk.factorBreakdown);

  const failureScenarios: AiFailureScenario[] = [];
  const recommendations: AiRecommendation[] = [];

  for (const factor of risk.factorBreakdown) {
    if (factor.weightedContribution <= 0) {
      continue;
    }
    const result = templateFor(factor, {
      functionConfig,
      outbound,
      inbound,
      resilience,
      model,
      metrics: ctx.metrics,
      dependencyHealth,
      selfArn,
      severity: severityForFactor(factor, model),
    });
    failureScenarios.push(...result.failureScenarios);
    recommendations.push(...result.recommendations);
  }

  return { summary, failureScenarios, recommendations };
}

function buildSummary(functionName: string, score: number, tier: string, factorBreakdown: RiskFactor[]): string {
  const contributing = [...factorBreakdown]
    .filter((f) => f.weightedContribution > 0)
    .sort((a, b) => b.weightedContribution - a.weightedContribution);

  if (contributing.length === 0) {
    return `${functionName} scores ${score}/100 (${tier} risk) — no individual risk factor is currently contributing points, so this score reflects a well-configured function relative to the current scoring model.`;
  }

  const lead = `${functionName} scores ${score}/100 (${tier} risk). The largest contributors are: `;
  const body = contributing
    .slice(0, 5)
    .map((f) => `${f.factor} (${f.weightedContribution}/${f.maxContribution} pts) — ${f.explanation}`)
    .join(' ');
  return lead + body;
}

/** `reason` grounds a recommendation in the exact factor/points/explanation that produced it. */
function reasonFor(factor: RiskFactor): string {
  return `${factor.factor} contributed ${factor.weightedContribution}/${factor.maxContribution} risk points: ${factor.explanation}`;
}

interface TemplateCtx {
  functionConfig: AiRiskAnalysisContext['functionConfig'];
  outbound: DependencyRecord[];
  inbound: DependencyRecord[];
  resilience: AiRiskAnalysisContext['resilience'];
  model: RiskScoringModel;
  metrics: AiRiskAnalysisContext['metrics'];
  dependencyHealth: DependencyHealthSnapshot[];
  selfArn: string;
  severity: RecommendationSeverity;
}

interface FactorTemplateResult {
  failureScenarios: AiFailureScenario[];
  recommendations: AiRecommendation[];
}

function empty(): FactorTemplateResult {
  return { failureScenarios: [], recommendations: [] };
}

function recommendation(
  ctx: TemplateCtx,
  factor: RiskFactor,
  fields: {
    title: string;
    description: string;
    affectedDependency: string;
    suggestedAWSService: SuggestedAwsService;
  },
): AiRecommendation {
  return { ...fields, severity: ctx.severity, reason: reasonFor(factor) };
}

function templateFor(factor: RiskFactor, ctx: TemplateCtx): FactorTemplateResult {
  switch (factor.factor) {
    case 'ERROR_RATE':
      return errorRateTemplate(factor, ctx);
    case 'THROTTLE_RATE':
      return throttleRateTemplate(factor, ctx);
    case 'MISSING_DLQ':
      return missingDlqTemplate(factor, ctx);
    case 'MISSING_RETRY_CONFIG':
      return missingRetryTemplate(factor, ctx);
    case 'TIMEOUT_HYGIENE':
      return timeoutHygieneTemplate(factor, ctx);
    case 'DURATION_TIMEOUT_RATIO':
      return durationTimeoutRatioTemplate(factor, ctx);
    case 'DIRECT_SERVICE_COUPLING':
      return directServiceCouplingTemplate(factor, ctx);
    case 'SYNCHRONOUS_DEPENDENCY_RATIO':
      return synchronousDependencyRatioTemplate(factor, ctx);
    case 'HIGH_FAN_OUT':
      return highFanOutTemplate(factor, ctx);
    case 'SINGLE_POINT_OF_FAILURE':
      return singlePointOfFailureTemplate(factor, ctx);
    case 'DEPENDENCY_HEALTH':
      return dependencyHealthTemplate(factor, ctx);
    case 'DEPENDENCY_COUNT':
      return empty(); // covered by HIGH_FAN_OUT / SYNCHRONOUS_DEPENDENCY_RATIO recommendations
    default:
      return empty();
  }
}

function errorRateTemplate(factor: RiskFactor, ctx: TemplateCtx): FactorTemplateResult {
  const syncDeps = ctx.outbound.filter((d) => SYNCHRONOUS_TARGET_TYPES.has(d.targetType));
  const depClause = syncDeps.length > 0 ? ` when calling ${syncDeps.map(describeDep).join(', ')}` : '';
  return {
    failureScenarios: [
      {
        title: 'Downstream failure surfaces as a user-facing error',
        description: `${ctx.functionConfig.functionName} is already failing on ${factor.rawValue}% of invocations in the observed window${depClause}. Without retries, each transient downstream error (a brief throttle, a timeout, a connection reset) becomes a permanent failure for that invocation.`,
      },
    ],
    recommendations: [
      recommendation(ctx, factor, {
        title: 'Add retry with exponential backoff around synchronous calls',
        description: `At a ${factor.rawValue}% error rate, wrap calls${depClause || " to this function's synchronous dependencies"} in a bounded retry loop with exponential backoff so transient failures self-heal instead of failing the invocation outright.`,
        affectedDependency: syncDeps[0]?.targetId ?? ctx.selfArn,
        suggestedAWSService: 'AWS_SDK_RETRY_CONFIGURATION',
      }),
      recommendation(ctx, factor, {
        title: 'Make the handler safe to retry',
        description: `Once retries are added for the ${factor.rawValue}% error rate above, a retried invocation must not double-process work — key any writes${depClause} on a request/message id (e.g. via the Lambda Powertools idempotency utility backed by Amazon DynamoDB) so a repeat delivery is a no-op.`,
        affectedDependency: ctx.selfArn,
        suggestedAWSService: 'AMAZON_DYNAMODB',
      }),
    ],
  };
}

function throttleRateTemplate(factor: RiskFactor, ctx: TemplateCtx): FactorTemplateResult {
  const concurrencyClause =
    ctx.functionConfig.reservedConcurrency !== undefined
      ? `reserved concurrency is currently set to ${ctx.functionConfig.reservedConcurrency}`
      : 'no reserved concurrency is currently configured';
  return {
    failureScenarios: [
      {
        title: 'Invocations are throttled under load',
        description: `${ctx.functionConfig.functionName} is being throttled on ${factor.rawValue}% of invocations (peak observed concurrency: ${ctx.metrics.concurrentExecutionsMax}); ${concurrencyClause}, so a burst in traffic has no headroom before requests start failing with a throttling error.`,
      },
    ],
    recommendations: [
      recommendation(ctx, factor, {
        title: 'Set or raise reserved concurrency',
        description: `${concurrencyClause}, and the observed throttle rate is ${factor.rawValue}%. Configure reserved concurrency sized to expected peak load (observed max: ${ctx.metrics.concurrentExecutionsMax} concurrent executions) so this function has a guaranteed allotment instead of competing for unreserved account concurrency.`,
        affectedDependency: ctx.selfArn,
        suggestedAWSService: 'AWS_LAMBDA_RESERVED_CONCURRENCY',
      }),
    ],
  };
}

function missingDlqTemplate(_factor: RiskFactor, ctx: TemplateCtx): FactorTemplateResult {
  const trigger = ctx.inbound[0];
  const triggerClause = trigger ? ` triggered via ${describeDep(trigger)}` : ' invoked asynchronously';
  return {
    failureScenarios: [
      {
        title: 'A failed invocation is silently dropped',
        description: `${ctx.functionConfig.functionName} is${triggerClause} with no dead-letter queue or on-failure destination configured. An invocation that exhausts its retries fails silently — there is no record of the event and no way to reprocess it.`,
      },
    ],
    recommendations: [
      recommendation(ctx, _factor, {
        title: 'Configure a Lambda destination or dead-letter queue for failures',
        description: `Add a Lambda on-failure destination (or DLQ)${triggerClause ? ` for the function's${triggerClause} invocation path` : ''} so events that exhaust retries are captured for inspection and replay instead of being lost.`,
        affectedDependency: trigger?.targetId ?? ctx.selfArn,
        suggestedAWSService: 'AWS_LAMBDA_DESTINATIONS',
      }),
    ],
  };
}

function missingRetryTemplate(factor: RiskFactor, ctx: TemplateCtx): FactorTemplateResult {
  const esmTrigger = ctx.inbound.find((d) => d.discoveryMethods.includes('EVENT_SOURCE_MAPPING'));
  const source = esmTrigger ? describeDep(esmTrigger) : 'its event source mapping';
  const dependency = esmTrigger?.targetId ?? ctx.selfArn;
  return {
    failureScenarios: [
      {
        title: 'A single bad record blocks the whole batch',
        description: `The event source mapping for ${source} is configured with zero retry attempts, so a poison-pill record (one that always throws) can stall processing of that shard/queue instead of being isolated and retried.`,
      },
    ],
    recommendations: [
      recommendation(ctx, factor, {
        title: 'Configure retry attempts on the event source mapping',
        description: `Set a positive \`maximumRetryAttempts\` on the event source mapping for ${source} instead of the current zero, so transient failures are retried before the record is sent to a DLQ/discarded.`,
        affectedDependency: dependency,
        suggestedAWSService: 'AWS_LAMBDA_EVENT_SOURCE_MAPPING',
      }),
      recommendation(ctx, factor, {
        title: 'Add jitter if you layer application-level retries on top',
        description: `If retry logic is also added inside the handler for ${source} (in addition to the event source mapping's own retry attempts), randomize the backoff delay (jitter) so many throttled/failed batches don't retry in lockstep and re-overwhelm the same downstream resource.`,
        affectedDependency: dependency,
        suggestedAWSService: 'APPLICATION_CODE',
      }),
    ],
  };
}

function timeoutHygieneTemplate(_factor: RiskFactor, ctx: TemplateCtx): FactorTemplateResult {
  const atMax = ctx.functionConfig.timeoutSeconds >= ctx.model.weights.timeoutHygiene.platformMaxTimeoutSeconds;
  return {
    failureScenarios: atMax
      ? [
          {
            title: 'A stuck invocation ties up concurrency for the full timeout',
            description: `Timeout is set to the platform maximum (${ctx.functionConfig.timeoutSeconds}s). A hung downstream call (e.g. a dependency that never responds) occupies this execution slot for the full ${ctx.functionConfig.timeoutSeconds}s instead of failing fast, amplifying the impact of any single stuck invocation under load.`,
          },
        ]
      : [],
    recommendations: [
      recommendation(ctx, _factor, {
        title: atMax ? 'Reduce the timeout to the actual expected duration' : 'Set an intentional timeout',
        description: atMax
          ? `Timeout is at the platform maximum (${ctx.functionConfig.timeoutSeconds}s). Right-size it to comfortably cover this function's real p95/p99 duration plus its downstream call timeouts, so a hung dependency fails fast instead of holding the execution slot for up to 15 minutes.`
          : `Timeout is at or below the unmodified AWS default (${ctx.functionConfig.timeoutSeconds}s), suggesting it was never deliberately tuned. Set it based on this function's actual observed duration and its dependencies' own timeout budgets.`,
        affectedDependency: ctx.selfArn,
        suggestedAWSService: 'AWS_LAMBDA_CONFIGURATION',
      }),
    ],
  };
}

function durationTimeoutRatioTemplate(factor: RiskFactor, ctx: TemplateCtx): FactorTemplateResult {
  const p95 = ctx.metrics.durationP95Ms;
  const pct = Math.round(Number(factor.rawValue) * 100);
  return {
    failureScenarios: [
      {
        title: 'Invocations are killed mid-flight on a bad day',
        description: `p95 duration (${p95 ?? 'n/a'}ms) is already running at ${pct}% of the configured ${ctx.functionConfig.timeoutSeconds}s timeout. A slightly slower downstream response — not even a full outage — is enough to push the invocation over its timeout and fail it partway through.`,
      },
    ],
    recommendations: [
      recommendation(ctx, factor, {
        title: 'Add headroom between observed duration and timeout',
        description: `p95 duration is ${pct}% of the ${ctx.functionConfig.timeoutSeconds}s timeout. Increase the timeout (or reduce work per invocation / raise memory to speed up CPU-bound work) so normal p95/p99 latency stays comfortably under the limit.`,
        affectedDependency: ctx.selfArn,
        suggestedAWSService: 'AWS_LAMBDA_CONFIGURATION',
      }),
    ],
  };
}

function directServiceCouplingTemplate(factor: RiskFactor, ctx: TemplateCtx): FactorTemplateResult {
  const coupled = ctx.outbound.filter((d) => ctx.model.weights.directServiceCoupling.targetTypes.includes(d.targetType));
  const list = coupled.map(describeDep).join(', ') || 'a data-plane/secret-store dependency';
  const dependency = coupled[0]?.targetId ?? ctx.selfArn;
  return {
    failureScenarios: [
      {
        title: 'No fallback when a directly-coupled data dependency is unavailable',
        description: `This function calls ${list} directly with no fallback path. If that resource is degraded or unavailable, the function has nothing to fall back to and fails outright.`,
      },
    ],
    recommendations: [
      recommendation(ctx, factor, {
        title: 'Add a fallback/degradation path for direct data-plane dependencies',
        description: `${list} ${coupled.length === 1 ? 'is' : 'are'} called directly with no fallback. Add a cached/last-known-good value, a default response, or a documented degraded-mode path for when the call fails.`,
        affectedDependency: dependency,
        suggestedAWSService: 'APPLICATION_CODE',
      }),
      recommendation(ctx, factor, {
        title: 'Add a circuit breaker around repeated failures',
        description: `Trip a circuit breaker after repeated failures calling ${list} so a sustained outage there fails fast (using the fallback above) instead of every invocation paying the full timeout for a resource that is currently down.`,
        affectedDependency: dependency,
        suggestedAWSService: 'APPLICATION_CODE',
      }),
    ],
  };
}

function synchronousDependencyRatioTemplate(factor: RiskFactor, ctx: TemplateCtx): FactorTemplateResult {
  const syncDeps = ctx.outbound.filter((d) => SYNCHRONOUS_TARGET_TYPES.has(d.targetType));
  const lambdaDep = syncDeps.find((d) => d.targetType === 'LAMBDA');
  const pct = Math.round(Number(factor.rawValue) * 100);

  const recommendations: AiRecommendation[] = [];
  if (lambdaDep) {
    recommendations.push(
      recommendation(ctx, factor, {
        title: `Decouple the synchronous call to ${lambdaDep.targetId} via SQS`,
        description: `${pct}% of this function's outbound dependencies are synchronous, including a direct Lambda-to-Lambda call to ${lambdaDep.targetId}. Publish to an SQS queue and let ${lambdaDep.targetId} consume from it instead, so this function no longer blocks on (or shares fate with) the downstream function.`,
        affectedDependency: lambdaDep.targetId,
        suggestedAWSService: 'AMAZON_SQS',
      }),
      recommendation(ctx, factor, {
        title: `Alternative: decouple ${lambdaDep.targetId} via EventBridge`,
        description: `If the call to ${lambdaDep.targetId} represents a business event (rather than a strict work queue), publish an event to EventBridge and let ${lambdaDep.targetId} subscribe as a target instead of being invoked synchronously.`,
        affectedDependency: lambdaDep.targetId,
        suggestedAWSService: 'AMAZON_EVENTBRIDGE',
      }),
    );
  } else if (syncDeps.length > 0) {
    recommendations.push(
      recommendation(ctx, factor, {
        title: 'Reduce reliance on synchronous dependency calls',
        description: `${pct}% (${syncDeps.length} of ${ctx.outbound.length}) of outbound dependencies are synchronous (${syncDeps.map(describeDep).join(', ')}). Where the caller doesn't need an immediate response, consider an asynchronous path for these calls to reduce how much of this function's latency and availability is inherited from them directly.`,
        affectedDependency: syncDeps[0].targetId,
        suggestedAWSService: 'APPLICATION_CODE',
      }),
    );
  }

  return { failureScenarios: [], recommendations };
}

function highFanOutTemplate(factor: RiskFactor, ctx: TemplateCtx): FactorTemplateResult {
  const names = ctx.outbound.map(describeDep).join(', ');
  return {
    failureScenarios: [
      {
        title: 'Combined failure probability across many dependencies',
        description: `This function fans out to ${factor.rawValue} unique dependencies (${names}). Even if each is individually reliable, the probability that at least one is degraded at any given moment compounds with the count — this function is exposed to every one of their outages.`,
      },
    ],
    recommendations: [
      recommendation(ctx, factor, {
        title: 'Cap blast radius with reserved concurrency',
        description: `With ${factor.rawValue} outbound dependencies, a slowdown in any one of them (${names}) can back up this function's concurrency and, transitively, put load on every other dependency it's still holding connections to. Set reserved concurrency to bound how many invocations can be in-flight at once.`,
        affectedDependency: ctx.selfArn,
        suggestedAWSService: 'AWS_LAMBDA_RESERVED_CONCURRENCY',
      }),
      recommendation(ctx, factor, {
        title: 'Add per-dependency circuit breakers',
        description: `Add an independent circuit breaker for each of this function's ${factor.rawValue} dependencies so one degraded dependency (among ${names}) doesn't consume the retry/timeout budget meant for the others.`,
        affectedDependency: ctx.selfArn,
        suggestedAWSService: 'APPLICATION_CODE',
      }),
    ],
  };
}

function singlePointOfFailureTemplate(factor: RiskFactor, ctx: TemplateCtx): FactorTemplateResult {
  const lambdaDep = ctx.outbound.find((d) => d.targetType === 'LAMBDA');
  if (lambdaDep) {
    return {
      failureScenarios: [
        {
          title: `Chained failure with ${lambdaDep.targetId}`,
          description: `This function synchronously invokes ${lambdaDep.targetId}. A failure, throttle, or slowdown in that function directly fails or delays this one — there is no independent path to complete the work.`,
        },
      ],
      recommendations: [
        recommendation(ctx, factor, {
          title: `Add a circuit breaker around the call to ${lambdaDep.targetId}`,
          description: `Guard the synchronous invocation of ${lambdaDep.targetId} with a circuit breaker so repeated failures there stop consuming this function's own concurrency/timeout budget.`,
          affectedDependency: lambdaDep.targetId,
          suggestedAWSService: 'APPLICATION_CODE',
        }),
        recommendation(ctx, factor, {
          title: `Break the direct chain to ${lambdaDep.targetId}`,
          description: `Replace the direct Lambda-to-Lambda invocation of ${lambdaDep.targetId} with an SQS queue between the two, removing this single point of failure and giving the downstream function its own retry/backpressure handling.`,
          affectedDependency: lambdaDep.targetId,
          suggestedAWSService: 'AMAZON_SQS',
        }),
      ],
    };
  }

  const soleDep = ctx.outbound.length === 1 ? ctx.outbound[0] : undefined;
  const depDesc = soleDep ? describeDep(soleDep) : 'its one synchronous dependency';
  return {
    failureScenarios: [
      {
        title: `No redundancy for ${depDesc}`,
        description: `This function has exactly one synchronous outbound dependency (${depDesc}) and nothing else — that dependency's failure is, by construction, this function's failure.`,
      },
    ],
    recommendations: [
      recommendation(ctx, factor, {
        title: `Add a fallback for ${depDesc}`,
        description: `With only ${depDesc} on the synchronous path, add a fallback (cached response, default value, or a degraded-mode path) so this function can still return something meaningful when that dependency is unavailable.`,
        affectedDependency: soleDep?.targetId ?? ctx.selfArn,
        suggestedAWSService: 'APPLICATION_CODE',
      }),
    ],
  };
}

function dependencyHealthTemplate(factor: RiskFactor, ctx: TemplateCtx): FactorTemplateResult {
  const unhealthyIds = findUnhealthyDependencyIds(ctx.dependencyHealth, ctx.model);
  const dependency = unhealthyIds[0] ?? ctx.selfArn;
  const list = unhealthyIds.length > 0 ? unhealthyIds.join(', ') : 'one or more dependencies';
  return {
    failureScenarios: [
      {
        title: 'Depending on an already-degraded resource',
        description: `${factor.rawValue} of this function's dependencies (${list}) currently show CloudWatch health signals at or above their unhealthy threshold. Calls to those dependencies are more likely to fail or be slow right now, independent of anything this function's own code does.`,
      },
    ],
    recommendations: [
      recommendation(ctx, factor, {
        title: 'Add a circuit breaker for currently-unhealthy dependencies',
        description: `${factor.rawValue} dependencies (${list}) are showing degraded CloudWatch signals. Add a circuit breaker so calls to a dependency that is actively unhealthy fail fast (and use the fallback below) instead of queuing up behind a resource that is already struggling.`,
        affectedDependency: dependency,
        suggestedAWSService: 'APPLICATION_CODE',
      }),
      recommendation(ctx, factor, {
        title: 'Add CloudWatch alarms on dependency health signals',
        description: `Pair the circuit breaker above with a CloudWatch alarm on the same metric(s) that flagged ${list} as unhealthy, so degraded dependencies are surfaced proactively instead of only being noticed through this function's own failures.`,
        affectedDependency: dependency,
        suggestedAWSService: 'AMAZON_CLOUDWATCH',
      }),
    ],
  };
}
