import { RiskTier } from './risk-result.model';

/**
 * Severity of the problem one recommendation addresses. Reuses the same
 * four-level scale as `RiskTier` (LOW/MEDIUM/HIGH/CRITICAL) for consistency
 * with the rest of the UI/report, but is a distinct concept: a function's
 * overall `riskLevel` and one recommendation's `severity` are computed
 * independently and are not required to agree.
 */
export type RecommendationSeverity = RiskTier;

/**
 * The controlled vocabulary of AWS services/features the AI risk-analysis
 * component may point a recommendation at (see docs/ai-risk-analysis.md).
 * Deliberately closed: `AiRiskAnalysisService` drops any value the model
 * output doesn't match one of these, rather than passing a hallucinated
 * service name through to callers. `APPLICATION_CODE` is the honest answer
 * for patterns (circuit breaker, idempotency, fallback logic) that AWS has
 * no single managed service for — they're implemented in the function's own
 * code, optionally backed by one of the other services here.
 */
export type SuggestedAwsService =
  | 'AMAZON_SQS'
  | 'AMAZON_SNS'
  | 'AMAZON_EVENTBRIDGE'
  | 'AWS_LAMBDA_DESTINATIONS'
  | 'AWS_LAMBDA_DEAD_LETTER_QUEUE'
  | 'AWS_LAMBDA_EVENT_SOURCE_MAPPING'
  | 'AWS_LAMBDA_RESERVED_CONCURRENCY'
  | 'AWS_LAMBDA_PROVISIONED_CONCURRENCY'
  | 'AWS_LAMBDA_CONFIGURATION'
  | 'AWS_STEP_FUNCTIONS'
  | 'AMAZON_CLOUDWATCH'
  | 'AMAZON_DYNAMODB'
  | 'AWS_SDK_RETRY_CONFIGURATION'
  | 'APPLICATION_CODE';

export type NarrativeSource = 'bedrock' | 'template';

export interface AiFailureScenario {
  title: string;
  description: string;
}

export interface AiRecommendation {
  title: string;
  description: string;
  severity: RecommendationSeverity;
  /**
   * The specific discovered dependency this recommendation concerns (a
   * `DependencyRecord.targetId`), or this function's own `functionArn` when
   * the recommendation is about the function's own configuration (timeout,
   * concurrency, idempotency) rather than an external dependency. Always
   * one or the other — never a free-floating, ungrounded reference.
   */
  affectedDependency: string;
  suggestedAWSService: SuggestedAwsService;
  reason: string;
}

/**
 * Output of the AI risk-analysis component. `functionName`,
 * `overallRiskScore`, `riskLevel`, and `scoringModelVersion` are echoed from
 * inputs already computed elsewhere (`LambdaFunctionConfig`,
 * `RiskScoreResult`) — the AI component never computes or alters them, and
 * never even trusts a model's own claims about them (see
 * `AiRiskAnalysisService`). `summary`, `failureScenarios`, and
 * `recommendations` are the validated, structured model output (or its
 * deterministic template-generated equivalent) — see docs/ai-risk-analysis.md.
 */
export interface AiRiskAnalysisResult {
  functionArn: string;
  functionName: string;
  scoringModelVersion: string;
  overallRiskScore: number;
  riskLevel: RiskTier;
  summary: string;
  failureScenarios: AiFailureScenario[];
  recommendations: AiRecommendation[];
  narrativeSource: NarrativeSource;
  /** The pinned Bedrock model ID used, when `narrativeSource` is 'bedrock'. */
  modelId?: string;
  generatedAt: string;
}
