import {
  AiFailureScenario,
  AiRecommendation,
  RecommendationSeverity,
  SuggestedAwsService,
} from '../../models/ai-risk-analysis.model';

export interface ParsedNarrativeAnalysis {
  summary: string;
  failureScenarios: AiFailureScenario[];
  recommendations: AiRecommendation[];
}

const VALID_SEVERITIES = new Set<RecommendationSeverity>(['LOW', 'MEDIUM', 'HIGH', 'CRITICAL']);

const VALID_AWS_SERVICES = new Set<SuggestedAwsService>([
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
]);

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function nonEmptyString(value: unknown): string | null {
  return typeof value === 'string' && value.trim().length > 0 ? value.trim() : null;
}

/**
 * Bedrock's Messages API sometimes wraps JSON in a markdown code fence
 * despite instructions not to — strip it defensively rather than failing.
 */
function stripCodeFences(raw: string): string {
  const trimmed = raw.trim();
  const fenced = trimmed.match(/^```(?:json)?\s*([\s\S]*?)\s*```$/i);
  return fenced ? fenced[1] : trimmed;
}

function parseFailureScenario(raw: unknown): AiFailureScenario | null {
  if (!isRecord(raw)) {
    return null;
  }
  const title = nonEmptyString(raw.title);
  const description = nonEmptyString(raw.description);
  if (!title || !description) {
    return null;
  }
  return { title, description };
}

/**
 * Validates one recommendation object against the required schema
 * (title, description, severity, affectedDependency, suggestedAWSService,
 * reason — all required, per docs/ai-risk-analysis.md) and grounds
 * `affectedDependency` against the set of facts the model was actually
 * given. Returns `null` — dropping the item rather than the whole
 * response — for anything that doesn't fully validate, so one malformed
 * recommendation in an otherwise-good response doesn't discard the rest.
 */
function parseRecommendation(
  raw: unknown,
  validAffectedDependencyIds: Set<string>,
): AiRecommendation | null {
  if (!isRecord(raw)) {
    return null;
  }
  const title = nonEmptyString(raw.title);
  const description = nonEmptyString(raw.description);
  const reason = nonEmptyString(raw.reason);
  const severity =
    typeof raw.severity === 'string' && VALID_SEVERITIES.has(raw.severity as RecommendationSeverity)
      ? (raw.severity as RecommendationSeverity)
      : null;
  const suggestedAWSService =
    typeof raw.suggestedAWSService === 'string' && VALID_AWS_SERVICES.has(raw.suggestedAWSService as SuggestedAwsService)
      ? (raw.suggestedAWSService as SuggestedAwsService)
      : null;
  const affectedDependency =
    typeof raw.affectedDependency === 'string' && validAffectedDependencyIds.has(raw.affectedDependency)
      ? raw.affectedDependency
      : null;

  if (!title || !description || !reason || !severity || !suggestedAWSService || !affectedDependency) {
    return null;
  }

  return { title, description, severity, affectedDependency, suggestedAWSService, reason };
}

/**
 * Validates and sanitizes a raw model response against the schema given in
 * the prompt (docs/ai-risk-analysis.md), grounding every recommendation in
 * the facts the model was actually given — an unknown severity level, an
 * unknown `suggestedAWSService`, or an `affectedDependency` that names
 * neither a discovered dependency nor the function's own ARN causes that
 * one recommendation to be dropped, not the whole response. Throws —
 * triggering the caller's deterministic-template fallback, so a malformed
 * response never reaches the application — only when the response is
 * unusable as a whole (not valid JSON, not an object, missing `summary`, or
 * ending up with zero usable recommendations after validation).
 */
export function parseNarrativeResponse(
  raw: string,
  functionArn: string,
  dependencyTargetIds: string[],
): ParsedNarrativeAnalysis {
  let json: unknown;
  try {
    json = JSON.parse(stripCodeFences(raw));
  } catch {
    throw new Error('Model response was not valid JSON.');
  }
  if (!isRecord(json)) {
    throw new Error('Model response was not a JSON object.');
  }

  const summary = nonEmptyString(json.summary);
  if (!summary) {
    throw new Error('Model response was missing a non-empty summary.');
  }
  // json.functionName is intentionally not read: AiRiskAnalysisService always
  // sets functionName from the already-known LambdaFunctionConfig, the same
  // "echo the fact we already have, never trust the model's copy of it" rule
  // applied to functionArn/overallRiskScore/riskLevel.

  const validAffectedDependencyIds = new Set<string>([functionArn, ...dependencyTargetIds]);

  const failureScenarios = Array.isArray(json.failureScenarios)
    ? json.failureScenarios.map(parseFailureScenario).filter((s): s is AiFailureScenario => s !== null)
    : [];

  const recommendations = Array.isArray(json.recommendations)
    ? json.recommendations
        .map((r) => parseRecommendation(r, validAffectedDependencyIds))
        .filter((r): r is AiRecommendation => r !== null)
    : [];

  if (recommendations.length === 0) {
    throw new Error('Model response contained no usable, valid recommendations after validation.');
  }

  return { summary, failureScenarios, recommendations };
}
