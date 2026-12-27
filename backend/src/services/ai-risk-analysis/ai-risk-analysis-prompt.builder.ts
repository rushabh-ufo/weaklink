import { RecommendationSeverity, SuggestedAwsService } from '../../models/ai-risk-analysis.model';
import { AiRiskAnalysisContext } from './ai-risk-analysis-context';

export interface NarrativePromptRequest {
  system: string;
  user: string;
}

const SEVERITY_LEVELS: RecommendationSeverity[] = ['LOW', 'MEDIUM', 'HIGH', 'CRITICAL'];

const SUGGESTED_AWS_SERVICES: SuggestedAwsService[] = [
  'AMAZON_SQS',
  'AMAZON_SNS',
  'AMAZON_EVENTBRIDGE',
  'AWS_LAMBDA_DESTINATIONS',
  'AWS_LAMBDA_DEAD_LETTER_QUEUE',
  'AWS_LAMBDA_EVENT_SOURCE_MAPPING',
  'AWS_LAMBDA_RESERVED_CONCURRENCY',
  'AWS_LAMBDA_PROVISIONED_CONCURRENCY',
  'AWS_LAMBDA_CONFIGURATION',
  'AWS_STEP_FUNCTIONS',
  'AMAZON_CLOUDWATCH',
  'AMAZON_DYNAMODB',
  'AWS_SDK_RETRY_CONFIGURATION',
  'APPLICATION_CODE',
];

const RESPONSE_SCHEMA = `{
  "functionName": string,                  // must exactly equal the function name given below
  "summary": string,                       // plain-language paragraph explaining WHY this function has this score, citing specific factors/dependencies
  "failureScenarios": [
    {
      "title": string,
      "description": string                // a concrete, specific way this function could fail in production
    }
  ],
  "recommendations": [
    {
      "title": string,
      "description": string,               // specific to this function's actual configuration/dependencies — no generic AWS advice
      "severity": string,                  // one of the "Allowed severity levels" below, only
      "affectedDependency": string,        // a targetId from "Dependencies" below, OR this function's own ARN (given below) if the recommendation is about the function's own configuration rather than a dependency
      "suggestedAWSService": string,       // one of the "Allowed AWS services" below, only
      "reason": string                     // why this specific recommendation applies here, referencing the actual risk factor(s)/metric(s)/config value(s) involved
    }
  ]
}`;

/**
 * Builds the Bedrock request for one function's narrative/recommendation
 * generation. Only the already-computed, structured facts below are
 * included — never raw AWS API responses, never environment variable
 * values (secret or not; they add no explanatory value here and are a
 * needless leak surface), never credentials. The score, tier, and factor
 * breakdown are presented as fixed, unchangeable facts the model must
 * explain, not values it can revise.
 */
export function buildNarrativePrompt(ctx: AiRiskAnalysisContext): NarrativePromptRequest {
  const { functionConfig, dependencies, metrics, dependencyHealth, resilience, risk } = ctx;

  const outbound = dependencies.filter((d) => d.direction === 'OUTBOUND_CALL');
  const inbound = dependencies.filter((d) => d.direction === 'INBOUND_TRIGGER');
  const validDependencyIds = dependencies.map((d) => d.targetId);

  const system = [
    'You are an AWS Lambda operational-risk analyst. You explain an already-computed, ',
    'final risk score and propose concrete resilience improvements. You never invent a ',
    'score, a dependency, or a risk factor that is not given to you, and you never change ',
    'the numeric score or risk tier you are given — those are locked and final. Every ',
    'recommendation must be specific to the architecture described below (name the actual ',
    'dependency, trigger, timeout value, or metric involved) rather than generic AWS advice. ',
    `Allowed severity levels: ${SEVERITY_LEVELS.join(', ')}. `,
    `Allowed AWS services for "suggestedAWSService": ${SUGGESTED_AWS_SERVICES.join(', ')}. `,
    'Respond with ONLY a single JSON object matching this exact shape, no prose outside it, ',
    'no markdown code fences:\n',
    RESPONSE_SCHEMA,
  ].join('');

  const user = [
    `## Function\n${functionConfig.functionName} (${functionConfig.functionArn})`,
    '',
    '## Locked risk result (do not change; explain it)',
    `overallRiskScore: ${risk.overallRiskScore}/100`,
    `riskLevel: ${risk.riskLevel}`,
    `scoringModelVersion: ${risk.scoringModelVersion}`,
    '',
    '## Risk factor breakdown (riskFactorId: weightedContribution/maxContribution — explanation)',
    ...risk.factorBreakdown.map(
      (f) => `- ${f.factor}: ${f.weightedContribution}/${f.maxContribution} — ${f.explanation}`,
    ),
    '',
    '## Lambda configuration',
    `runtime: ${functionConfig.runtime}`,
    `memorySizeMb: ${functionConfig.memorySizeMb}`,
    `timeoutSeconds: ${functionConfig.timeoutSeconds}`,
    `reservedConcurrency: ${functionConfig.reservedConcurrency ?? 'not set'}`,
    `deadLetterConfig: ${functionConfig.deadLetterConfig ? functionConfig.deadLetterConfig.targetArn : 'not set'}`,
    `destinations.onFailure: ${functionConfig.destinations?.onFailure ?? 'not set'}`,
    `destinations.onSuccess: ${functionConfig.destinations?.onSuccess ?? 'not set'}`,
    `vpc: ${functionConfig.vpcConfig ? functionConfig.vpcConfig.vpcId : 'not attached'}`,
    '',
    '## Dependencies (targetType targetId — direction, confidence, discoveryMethods)',
    ...(dependencies.length > 0
      ? dependencies.map(
          (d) =>
            `- ${d.targetType} ${d.targetId} — ${d.direction}, confidence=${d.confidence}, via [${d.discoveryMethods.join(', ')}]${d.relationshipType ? `, relationship=${d.relationshipType}` : ''}`,
        )
      : ['(none discovered)']),
    `Outbound dependency count: ${outbound.length}. Inbound trigger count: ${inbound.length}.`,
    '',
    '## Metrics (window ' + metrics.windowStart + ' to ' + metrics.windowEnd + ')',
    `status: ${metrics.status}`,
    `hasInvocations: ${metrics.hasInvocations}`,
    `invocations: ${metrics.invocations}, errors: ${metrics.errors}, throttles: ${metrics.throttles}`,
    `errorRatePercent: ${metrics.errorRatePercent ?? 'n/a'}`,
    `throttleRatePercent: ${metrics.throttleRatePercent ?? 'n/a'}`,
    `durationAvgMs: ${metrics.durationAvgMs ?? 'n/a'}, durationP95Ms: ${metrics.durationP95Ms ?? 'n/a'}`,
    `concurrentExecutionsMax: ${metrics.concurrentExecutionsMax}`,
    '',
    '## Dependency health',
    ...(dependencyHealth.length > 0
      ? dependencyHealth.flatMap((snapshot) => [
          `- ${snapshot.targetType} ${snapshot.targetId}:`,
          ...snapshot.metrics.map((m) => `    ${m.name} (${m.stat}): ${m.status === 'OK' ? m.value : `UNAVAILABLE (${m.reason ?? 'unknown reason'})`}`),
        ])
      : ['(no dependency health data)']),
    '',
    '## Existing resilience controls',
    'Implemented:',
    ...(resilience.implementedControls.length > 0
      ? resilience.implementedControls.map((c) => `- ${c.category} (${c.label}) on ${c.scope}`)
      : ['- none']),
    'Missing (applicable but not configured):',
    ...(resilience.missingControls.length > 0
      ? resilience.missingControls.map((c) => `- ${c.category} (${c.label}) on ${c.scope}`)
      : ['- none']),
    '',
    `## Valid "affectedDependency" values you may cite: ${functionConfig.functionArn} (the function itself)${validDependencyIds.length > 0 ? ', ' + validDependencyIds.join(', ') : ''}`,
  ].join('\n');

  return { system, user };
}
