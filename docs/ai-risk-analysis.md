# AI risk-analysis component — design & implementation

Full design: [`design/DESIGN.md`](design/DESIGN.md) §8 ("Amazon Bedrock — optional
AI-enriched recommendations"). Full deterministic scoring reference:
[`risk-scoring.md`](risk-scoring.md).

**Status:** implemented — `AiRiskAnalysisService`
(`backend/src/services/ai-risk-analysis.service.ts`) and its supporting
modules under `backend/src/services/ai-risk-analysis/`; comprehensive unit
tests in `backend/tests/unit/services/ai-risk-analysis*`. Called from
`AnalysisOrchestratorService` for every analyzed function — see
[`analysis-orchestration.md`](analysis-orchestration.md#wiring-bedrock-per-job)
— but **not yet wired into `template.yaml`** (no `BEDROCK_MODEL_ID`, no
`bedrock:InvokeModel` IAM policy yet — see [`architecture.md`](architecture.md)),
so in practice every job still gets the deterministic template analysis
below rather than a Bedrock-generated narrative until that's added.

## What it does

Given one function's already-finalized `RiskScoreResult` (from
`RiskEngineService`) plus the same structured inputs that produced it —
Lambda configuration, dependencies, metrics, dependency health, and existing
resilience controls — the component requires the model to return **structured
JSON** matching an exact schema, validates every field, and produces an
`AiRiskAnalysisResult` (`backend/src/models/ai-risk-analysis.model.ts`).

## The required schema

The model must respond with a single JSON object:

```
{
  "functionName": string,
  "summary": string,
  "failureScenarios": [ { "title": string, "description": string } ],
  "recommendations": [
    {
      "title": string,
      "description": string,
      "severity": "LOW" | "MEDIUM" | "HIGH" | "CRITICAL",
      "affectedDependency": string,   // a discovered dependency's targetId, or the function's own ARN
      "suggestedAWSService": string,  // one of the closed SuggestedAwsService values below
      "reason": string
    }
  ]
}
```

`SuggestedAwsService` (`backend/src/models/ai-risk-analysis.model.ts`) is a
closed vocabulary: `AMAZON_SQS`, `AMAZON_SNS`, `AMAZON_EVENTBRIDGE`,
`AWS_LAMBDA_DESTINATIONS`, `AWS_LAMBDA_DEAD_LETTER_QUEUE`,
`AWS_LAMBDA_EVENT_SOURCE_MAPPING`, `AWS_LAMBDA_RESERVED_CONCURRENCY`,
`AWS_LAMBDA_PROVISIONED_CONCURRENCY`, `AWS_LAMBDA_CONFIGURATION`,
`AWS_STEP_FUNCTIONS`, `AMAZON_CLOUDWATCH`, `AMAZON_DYNAMODB`,
`AWS_SDK_RETRY_CONFIGURATION`, `APPLICATION_CODE` (the honest answer for a
pattern — circuit breaker, idempotency, fallback logic — that AWS has no
single managed service for; it's implemented in the function's own code,
optionally backed by one of the other services in the list). Together these
cover every technique named in the product brief: retry with exponential
backoff and jitter (`AWS_SDK_RETRY_CONFIGURATION`/`APPLICATION_CODE`), a DLQ
(`AWS_LAMBDA_DEAD_LETTER_QUEUE`/`AWS_LAMBDA_DESTINATIONS`), SQS- or
EventBridge-based decoupling, fallback mechanisms and circuit breakers
(`APPLICATION_CODE`), timeout tuning and concurrency controls
(`AWS_LAMBDA_CONFIGURATION`/`*_CONCURRENCY`), and idempotency
(`AMAZON_DYNAMODB`, matching the AWS Lambda Powertools idempotency utility's
own storage backend).

## Validating the model's response — handling malformed responses

`ai-risk-analysis-response.parser.ts` is the boundary between "whatever text
came back from Bedrock" and "what the rest of the application is allowed to
see". It never trusts the raw response:

- Strips a markdown code fence if the model wrapped its JSON in one (common
  even when instructed not to).
- `JSON.parse` failure, a non-object result, or a missing/empty `summary`
  makes the **whole response unusable** — the parser throws, and
  `AiRiskAnalysisService` catches that and falls back to the deterministic
  template (see below). The application is never handed a response it can't
  fully make sense of.
- Each item in `failureScenarios` and `recommendations` is validated
  independently. A malformed *item* (missing a required field, an unknown
  `severity`, an unknown `suggestedAWSService`, an `affectedDependency` that
  names neither a discovered dependency nor the function's own ARN) is
  **dropped**, not treated as fatal — one bad recommendation in an otherwise
  good response doesn't discard the rest.
- If every recommendation ends up dropped, the parser throws (a "structured
  analysis" with zero usable recommendations isn't useful), which again
  triggers the template fallback.
- `functionName` is read from the schema (the model is required to send it)
  but **never used** — `AiRiskAnalysisService` always sets it from the
  already-known `LambdaFunctionConfig.functionName`, the same
  "echo the fact we already have, never trust the model's copy of it" rule
  applied to `functionArn`/`overallRiskScore`/`riskLevel`.

## Design principles

1. **Never changes the score.** `overallRiskScore`, `riskLevel`, and
   `scoringModelVersion` are copied verbatim from the input `RiskScoreResult`
   into `AiRiskAnalysisResult` — the component only ever reads `risk`, never
   computes or adjusts it (mirrors `RiskEngineService`'s own "no LLM in the
   numeric path" rule — see `risk-scoring.md` principle 1). Unit tests assert
   both that the input `risk` object is never mutated and that a model
   response which tries to smuggle in a different `overallRiskScore`/
   `riskLevel` is ignored.
2. **Ordering is deterministic, even for AI-authored recommendations.**
   `recommendation-prioritizer.ts`'s `sortRecommendationsBySeverity` always
   sorts the final `recommendations` array by `severity`
   (CRITICAL → HIGH → MEDIUM → LOW), stable on ties — applied uniformly
   regardless of whether `severity` came from the model or the deterministic
   template, so a model can't bury a CRITICAL recommendation at the bottom of
   the list just by listing it last.
3. **Grounded, not generic.** Every recommendation must reference a real
   dependency `targetId` (or the function's own ARN) via
   `affectedDependency`, and use only a closed `suggestedAWSService` value —
   enforced by the parser as described above.
4. **Never blocks the pipeline.** With no `NarrativeModelClient` configured
   (Bedrock disabled — the default), or if the model call throws, times out,
   or returns a response that fails validation, `AiRiskAnalysisService`
   falls back to `ai-risk-analysis-template.generator.ts` — a fully
   deterministic, rule-based generator that produces the same schema
   (grounded summary, failure scenarios, recommendations with severity
   computed via `classifyRiskTier` against each factor's own share of its
   max contribution) purely from the given inputs, with no model call at
   all. `narrativeSource: 'template' | 'bedrock'` on the result always says
   which path produced it (matches design/DESIGN.md §8's `narrativeSource` field
   and spec FR-OPS-4's partial-failure-isolation rule).
5. **No secrets or raw AWS payloads reach the model.** The prompt built by
   `ai-risk-analysis-prompt.builder.ts` includes only the same structured,
   already-redacted facts every other part of this system persists — it
   never includes `environmentVariables` at all (redacted or not; they add
   no explanatory value here and are a needless leak surface).

## Module layout

| File | Responsibility |
|---|---|
| `models/ai-risk-analysis.model.ts` | `SuggestedAwsService` (closed vocabulary), `RecommendationSeverity`, `AiFailureScenario`, `AiRecommendation`, `AiRiskAnalysisResult` |
| `services/ai-risk-analysis.service.ts` | Orchestrator: calls the model client if configured, validates/sanitizes its response, falls back to the template on any failure, sorts by severity, and assembles the final result |
| `services/ai-risk-analysis/ai-risk-analysis-context.ts` | `AiRiskAnalysisContext` — the read-only bag of inputs (config, dependencies, metrics, dependency health, resilience, the locked `risk` result) shared by every module below |
| `services/ai-risk-analysis/ai-risk-analysis-prompt.builder.ts` | Builds the Bedrock system/user prompt from a context — the closed vocabularies, the required response JSON schema, and every fact the model is allowed to cite |
| `services/ai-risk-analysis/ai-risk-analysis-response.parser.ts` | Validates and sanitizes a raw model response against the schema, dropping anything malformed or ungrounded; throws (triggering the template fallback) only when the response is unusable as a whole |
| `services/ai-risk-analysis/ai-risk-analysis-template.generator.ts` | The deterministic fallback — one rule per risk factor, each grounded in the actual dependency/config/metric that drove that factor's contribution |
| `services/ai-risk-analysis/recommendation-prioritizer.ts` | `sortRecommendationsBySeverity` — final ordering, regardless of source |
| `services/ai-risk-analysis/bedrock-narrative.client.ts` | `NarrativeModelClient` interface + `BedrockNarrativeClient`, a thin wrapper around Bedrock's `InvokeModel` for one pinned Anthropic Claude model |

## Configuration

`ApplicationConfig.bedrockModelId` (env `BEDROCK_MODEL_ID`) is the one pinned
model ID/ARN the `Narrative Generator` Lambda is allowed to call (design/DESIGN.md
§8). It is optional — undefined is a valid, fully-functional configuration
that means `AiRiskAnalysisService` should be constructed with no
`NarrativeModelClient`, always producing the deterministic template
analysis.
