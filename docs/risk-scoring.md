# Risk Scoring — algorithm design & implementation

Full design: [`../DESIGN.md`](../DESIGN.md) §5 ("Risk analysis pipeline") and
[`../SPECIFICATION.md`](../SPECIFICATION.md) FR-RISK-1..5, FR-REC-1..3.

**Status:** fully designed, encoded as a versioned, machine-readable
configuration (`backend/src/config/risk-scoring-model.ts`, schema in
`backend/src/models/risk-scoring-config.model.ts`), **and implemented**:
`RiskEngineService.score()` (`backend/src/services/risk-engine.service.ts`)
applies every formula below and is comprehensively unit-tested, including
dedicated LOW/MEDIUM/HIGH/CRITICAL end-to-end scenarios
(`backend/tests/unit/services/risk-engine.service.test.ts`). Called from
`AnalysisOrchestratorService` for every analyzed function — see
[`analysis-orchestration.md`](analysis-orchestration.md).

## Design principles

1. **Deterministic, no LLM.** The score is a pure function of already-computed,
   structured inputs (`LambdaFunctionConfig`, `DependencyRecord[]`,
   `FunctionMetricsSummary`, `DependencyHealthSnapshot[]`, `ResilienceAssessment`)
   run through arithmetic and table lookups. No step in this computation may
   call a model — an LLM is never involved in producing the number (see
   `DESIGN.md` §8: any future Bedrock usage only rephrases an *already-final*
   score into narrative text, never computes or adjusts it).
2. **Additive, capped, per-factor.** The score is the sum of 12 independently
   computed factor contributions, each capped at its own maximum, with the
   total clamped to `[0, 100]`. This is what makes it explainable — every
   point in the final score traces to exactly one factor's formula and inputs.
3. **Externally configurable, versioned.** Every weight, threshold, and ramp
   in this document is a field in `RiskScoringModel` (see
   `backend/src/models/risk-scoring-config.model.ts`), not a hardcoded
   constant in the engine. Changing a weight is a reviewable diff to
   `backend/src/config/risk-scoring-model.ts`'s `version`/`effectiveFrom`
   fields plus the changed number — never a code change to the engine itself
   (spec FR-RISK-2).
4. **Dependency risk, not general operational health.** This tool's whole
   purpose is identifying functions at risk *because of their dependencies*
   (see root `README.md`). Consistent with that, the weights below
   deliberately let dependency-structural factors (fan-out, synchronous
   coupling, direct coupling, single points of failure, missing DLQ/retry —
   66 of 100 points) outweigh raw operational symptoms (error rate, throttle
   rate, duration pressure — 35 of 100 points) that could stem from causes
   entirely unrelated to dependencies (a bad code deploy, a logic bug). A
   function can be operationally perfect right now and still be one outage
   away from a bad day because of how it's wired to its dependencies — that
   latent risk is what this score is designed to surface.
5. **Never fail a function's score because one input is incomplete.** Every
   factor formula below states explicitly what happens when its input is
   partly or fully unavailable (a metrics fetch failed, a dependency's health
   data is `UNAVAILABLE`, etc.) — the rule throughout is "contribute 0 for
   this factor and say so in the breakdown," never "guess," and never "throw
   and fail the whole function's analysis" — consistent with every discovery
   module built so far (spec FR-OPS-4).

## The 12 factors

Every factor's contribution is computed independently, then summed. `HC` in a
formula abbreviates "does not apply / contributes 0" — the explicit
"not applicable" case, distinct from "applies and is 0 because it's healthy."

### 1. Lambda error rate — max 15

```
if not hasInvocations or metrics.status == 'UNAVAILABLE': contribute 0
else: contribution = min(15, errorRatePercent * 0.75)
```
Saturates at **20% error rate** (`20 * 0.75 = 15`) — a one-in-five failure
rate is treated as maximally severe for this factor; error rate above that
adds no further points here (the function is already in serious trouble;
piling on more points for 50% vs. 90% wouldn't add explanatory value).

### 2. Throttling rate — max 10

```
if not hasInvocations or metrics.status == 'UNAVAILABLE': contribute 0
else: contribution = min(10, throttleRatePercent * 0.5)
```
Saturates at **20% throttle rate**. Weighted below error rate: throttling is
usually a capacity/concurrency-configuration problem (fixable by adjusting
reserved/provisioned concurrency) rather than a correctness problem.

### 3. Number of dependencies (base fan-out) — max 8

```
n = count of unique OUTBOUND_CALL dependency targets (deduplicated by targetId)
contribution = min(8, n * 1)
```
A flat point per outbound dependency, saturating at 8 — every dependency is
one more thing that can fail, independent of *how* it's called. The
*nonlinear* penalty for especially high fan-out is factor 11, layered on top
of this linear base.

### 4. Synchronous dependency ratio — max 10

```
syncDeps = outbound deps classified SYNCHRONOUS (see classification below)
totalDeps = all outbound deps
if totalDeps == 0: contribute 0
else: contribution = (syncDeps / totalDeps) * 10
```

**Synchronous vs. asynchronous classification** (by `targetType`, since that's
what discovery currently gives us reliably):

| Synchronous (the function blocks on, and uses, the response) | Asynchronous (fire-and-forget; the target absorbs backpressure) |
|---|---|
| DYNAMODB, S3, SECRETS_MANAGER, SSM_PARAMETER, API_GATEWAY, LAMBDA, STEP_FUNCTIONS | SQS, SNS, EVENTBRIDGE, KINESIS |

This is a documented default heuristic based on target type, not a detected
invocation mode — a genuine limitation stated plainly. (`LAMBDA` and
`STEP_FUNCTIONS` default to "synchronous" because most integrations use them
that way; a future model version could refine this if invocation-type
metadata becomes available from discovery.) `DYNAMODB_STREAMS`, `AMAZON_MQ`,
`MSK`, and `OTHER` don't occur as outbound targets today and are excluded
from both sides.

### 5. Dependency health — max 10

```
unhealthy = count of dependencies where any 'OK'-status health metric
            meets/exceeds its configured unhealthyThreshold
contribution = min(10, unhealthy * 3)
```

Unhealthy thresholds (from `weights.dependencyHealth.unhealthyThresholds`,
see [`dependency-discovery.md`](dependency-discovery.md) for what each metric
means):

| Metric | Unhealthy at/above |
|---|---|
| `ApproximateNumberOfMessagesVisible` | 1000 |
| `ApproximateAgeOfOldestMessage` | 300 (seconds — a 5-minute-old backlog) |
| `ThrottledRequests` | 1 |
| `SystemErrors` | 1 |
| `5XXError` | 1 |
| `Errors` (dependency Lambda) | 1 |
| `Throttles` (dependency Lambda) | 1 |
| `ExecutionsFailed` | 1 |
| `ExecutionsTimedOut` | 1 |

`4XXError` is deliberately excluded — client-side errors on a dependency are a
weaker, noisier health signal than the others. A dependency whose health
snapshot is entirely `UNAVAILABLE` (§ [dependency-discovery.md](dependency-discovery.md))
is excluded from the unhealthy count — "we don't know" is not "it's unhealthy".

### 6. Absence of DLQ / failure capture — max 8 (applicability-gated)

```
relevantEntries = (resilience.implementedControls + resilience.missingControls)
                   .filter(c => c.category in {LAMBDA_DLQ, LAMBDA_DESTINATION_ON_FAILURE})
if relevantEntries.length == 0: contribute 0   // ResilienceAnalyzerService determined this doesn't apply
else:
  hasFailureCapture = resilience.implementedControls.some(c => c.category in {LAMBDA_DLQ, LAMBDA_DESTINATION_ON_FAILURE})
  contribution = hasFailureCapture ? 0 : 8
```
The risk engine doesn't re-derive applicability itself — it just checks
whether `ResilienceAnalyzerService` (see "Resilience control detection"
below) produced *any* `LAMBDA_DLQ`/`LAMBDA_DESTINATION_ON_FAILURE` entry at
all. If it produced neither (e.g. the function is invoked only via API
Gateway, where failures propagate directly to the caller), this factor is
not applicable. Either a DLQ or an on-failure destination satisfies "has
failure capture".

### 7. Absence of retry mechanism — max 6 (applicability-gated)

```
relevantEntries = (resilience.implementedControls + resilience.missingControls)
                   .filter(c => c.category == EVENT_SOURCE_MAPPING_RETRY_CONFIG)
if relevantEntries.length == 0: contribute 0   // not applicable
else: contribution = resilience.missingControls.some(c => c.category == EVENT_SOURCE_MAPPING_RETRY_CONFIG) ? 6 : 0
```
As with factor 6, applicability and detection both live in
`ResilienceAnalyzerService` — scoped to event-source-mapping-triggered
functions (SQS/Kinesis/DynamoDB Streams/Amazon MQ/MSK) because that's the one
place retry configuration is directly observable from discovery.
Application-level retry logic in a function's own code isn't statically
detectable with confidence, so it's out of scope for this factor rather than
guessed at.

### 8. Timeout configuration hygiene — max 5

```
if timeoutSeconds >= 900: contribution = 5   // platform maximum — a stuck invocation ties up concurrency for up to 15 minutes
else if timeoutSeconds <= 3: contribution = 3 // unmodified AWS default — usually means it was never tuned
else: contribution = 0
```
This factor is about the *raw setting itself* (a configuration-hygiene smell)
— it's distinct from factor 9, which is about how observed duration compares
to whatever the timeout is set to.

### 9. High execution duration relative to timeout — max 10

```
durationMs = metrics.durationP95Ms ?? metrics.durationAvgMs
if durationMs is null or not hasInvocations or metrics.status == 'UNAVAILABLE': contribute 0
else:
  ratio = durationMs / (timeoutSeconds * 1000)
  contribution = min(10, max(0, ratio - 0.5) * 20)
```
A linear ramp: 0 contribution at ratio ≤ 0.5 (comfortably under timeout), full
10 points at ratio ≥ 1.0 (regularly hitting the timeout). Prefers p95 over
average — p95 answers "how close do we get on a bad day", a more relevant
question for risk than the average case.

### 10. Direct service coupling — max 6

```
directTargets = ['DYNAMODB', 'S3', 'SECRETS_MANAGER', 'SSM_PARAMETER']
n = count of outbound deps whose targetType is in directTargets
contribution = min(6, n * 2)
```
Distinct from factor 4 (which is about latency/availability propagation
broadly): this one specifically penalizes hard-wired coupling to data-plane
and secret-store services, which are architecturally rigid — there's rarely a
natural fallback, cache, or circuit-breaker path for "the table this function
reads is down."

### 11. High fan-out (nonlinear) — tiered, max 7

```
n = same unique outbound dependency count as factor 3
contribution = n >= 9 ? 7 : n >= 6 ? 4 : 0
```
Layered on top of factor 3's linear count. Justification: for independent
dependencies each with their own (imperfect) availability, overall success
probability falls off *faster* than linearly as the number of dependencies
grows (roughly `availability^n`) — coordinating many downstream systems is a
disproportionately riskier architecture than the raw count alone suggests.
Modeled as tiers rather than an unadjusted exponential formula, so it stays
transparent and directly explainable in the breakdown.

### 12. Single point of failure — max 5

```
lambdaToLambdaSync = any outbound dependency has targetType == 'LAMBDA'
soleSyncDependency = exactly 1 total outbound dependency, and it is synchronous
isSpof = lambdaToLambdaSync || soleSyncDependency
contribution = isSpof ? 5 : 0
```
Two narrow, specifically-named conditions rather than a broad heuristic:
**chained synchronous Lambda-to-Lambda invocation** is a documented
anti-pattern in AWS's own Well-Architected guidance (amplifies latency, cost,
and blast radius, and creates exactly one non-redundant path to get the job
done); a function with **exactly one synchronous dependency and nothing
else** has, by construction, no redundancy — that dependency's failure is the
function's failure, full stop.

## Why the weights sum the way they do

| # | Factor | Max | Rationale |
|---|---|---|---|
| 1 | Error rate | 15 | Strongest single signal of a function actively failing today |
| 2 | Throttling rate | 10 | Serious, but usually a fixable capacity/config issue |
| 3 | Dependency count (base) | 8 | Every dependency is one more failure mode |
| 4 | Synchronous dependency ratio | 10 | Sync coupling propagates latency and failure directly |
| 5 | Dependency health | 10 | A dependency that's *already* struggling compounds real-time risk |
| 6 | Missing DLQ | 8 | No failure-capture means silent data/event loss on error |
| 7 | Missing retry config | 6 | Scoped narrowly (ESM only) where it's actually measurable |
| 8 | Timeout hygiene | 5 | A configuration smell, not a confirmed problem — lighter weight |
| 9 | Duration/timeout ratio | 10 | Frequent near-timeouts are a leading indicator of real timeouts |
| 10 | Direct service coupling | 6 | Architectural rigidity, narrower than factor 4 |
| 11 | High fan-out (bonus) | 7 | Nonlinear risk from coordinating many dependencies |
| 12 | Single point of failure | 5 | Narrow, high-confidence structural anti-patterns |
| | **Total** | **100** | Enforced by a unit test — see below |

A genuinely bad function (many of these compounding at once) lands solidly in
CRITICAL; a function with one moderate issue and nothing else typically lands
in LOW or the low end of MEDIUM — worked examples validating this are in the
model's test file's companion reasoning (see `RISK_SCORING_MODEL_V1`'s
doc comment) and can be re-derived directly from the formulas above.

**Invariant, enforced in code:** `tests/unit/config/risk-scoring-model.test.ts`
asserts every factor's maximum contribution sums to exactly 100 and that the
four tier thresholds partition `[0, 100]` with no gaps or overlaps — an
edit to any weight that breaks either invariant fails that test, not just
this document.

## Classification

| Score | Tier |
|---|---|
| 0–29 | LOW |
| 30–49 | MEDIUM |
| 50–74 | HIGH |
| 75–100 | CRITICAL |

`classifyRiskTier(score, tierThresholds)`
(`backend/src/services/risk-scoring/classify-risk-tier.ts`) is the total,
pure lookup function realizing this table — implemented and unit-tested now,
since it's a direct, unambiguous transcription of the bands above rather than
part of the (still-undesigned-into-code) weighted-scoring engine itself.

## Explainability — the breakdown shape

Every factor produces one `RiskFactor` (`backend/src/models/risk-result.model.ts`):

```ts
{
  factor: 'ERROR_RATE',           // one of the 12 RiskFactorId values
  rawValue: 23.4,                  // the measured input (errorRatePercent here)
  maxContribution: 15,             // this factor's ceiling — makes a 0 visibly "not a problem", not "not evaluated"
  weightedContribution: 15,        // what it actually contributed (capped)
  explanation: 'Error rate 23.4% meets the 20% saturation threshold for this factor (max contribution).',
}
```

A `RiskScoreResult` (same file) is `{ functionArn, overallRiskScore, riskLevel,
scoringModelVersion, factorBreakdown: RiskFactor[], resilienceMechanisms }` —
one `RiskFactor` per factor, always all 12, even when a factor contributes 0
or doesn't apply (with `explanation` saying which and why), so the breakdown
is a complete audit trail, not just a list of problems found.
`resilienceMechanisms` (a `ResilienceAssessment` — see
`backend/src/models/resilience.model.ts` and "Resilience control detection"
below) echoes back exactly what `ResilienceAnalyzerService.analyze()`
detected, as `{ implementedControls, missingControls }`, so the result is
self-contained.

## Resilience control detection

`ResilienceAnalyzerService.analyze(functionConfig, dependencies)`
(`backend/src/services/resilience-analyzer.service.ts`) is the direct input
to factors 6 and 7 above, and is implemented as a modular registry of
`ResilienceControlDetector`s (`backend/src/services/resilience/`) — the same
pattern as the trigger/dependency/health resolvers. Adding a new control is
one new detector class registered in the constructor; no other code changes.

| Detector | Category | Detection source |
|---|---|---|
| `LambdaConfigControlsDetector` | `LAMBDA_DLQ` | `functionConfig.deadLetterConfig` — no AWS call |
| `LambdaConfigControlsDetector` | `RESERVED_CONCURRENCY` | `functionConfig.reservedConcurrency` (a value of exactly 0 counts as *missing* — it throttles the function entirely) — no AWS call |
| `LambdaAsyncInvokeControlsDetector` | `LAMBDA_DESTINATION_ON_SUCCESS`, `LAMBDA_DESTINATION_ON_FAILURE`, `LAMBDA_ASYNC_RETRY_CONFIG` | `lambda:GetFunctionEventInvokeConfig` |
| `EventSourceMappingControlsDetector` | `EVENT_SOURCE_MAPPING_RETRY_CONFIG` | Already-discovered ESM trigger metadata (`EventSourceMappingTriggerResolver`) — no new AWS call |
| `EventBridgeControlsDetector` | `EVENTBRIDGE_RETRY_POLICY` | Already-discovered EventBridge rule-target metadata (`EventBridgeTriggerResolver`) — no new AWS call |
| `SqsControlsDetector` | `SQS_REDRIVE_POLICY` | `sqs:GetQueueAttributes` (`RedrivePolicy`) per unique SQS dependency |
| `StepFunctionsControlsDetector` | `STEP_FUNCTIONS_RETRY_CATCH` | `states:DescribeStateMachine`, recursively searched for any `Retry`/`Catch` key |

Three principles carried over from the rest of this project:

- **Applicability, not just presence/absence.** `LAMBDA_DLQ`,
  `LAMBDA_DESTINATION_ON_SUCCESS/ON_FAILURE`, and `LAMBDA_ASYNC_RETRY_CONFIG`
  only apply to asynchronous-style invocations (`appliesToAsyncFailureHandling`
  — the same "not purely API Gateway" rule factor 6 used to implement
  itself); a purely synchronous function gets **no entry at all** for these
  categories, in neither list.
- **A platform default is not a gap.** `GetFunctionEventInvokeConfig`
  throwing `ResourceNotFoundException` means no explicit config was ever set
  — AWS's own default (2 retries) applies implicitly, so
  `LAMBDA_ASYNC_RETRY_CONFIG` is reported *implemented* with
  `evidence: { maximumRetryAttempts: 'default (2)' }`, not missing. The same
  reasoning applies to `EVENTBRIDGE_RETRY_POLICY` (EventBridge's own default
  is a generous 185 retries over 24 hours) — only an *explicit*
  `MaximumRetryAttempts: 0` counts as disabled.
- **A control that can't be checked is omitted, not guessed.** A per-queue or
  per-state-machine AWS call that fails (permissions, cross-account, already
  deleted) drops that one entry from the result entirely — it never defaults
  to "missing". The whole assessment never throws over one detector's or one
  resource's failure.

## Interfaces

`RiskEngineService.score()` (`backend/src/services/risk-engine.service.ts`):

```ts
score(
  functionConfig: LambdaFunctionConfig,
  dependencies: DependencyRecord[],
  metrics: FunctionMetricsSummary,
  dependencyHealth: DependencyHealthSnapshot[],
  resilience: ResilienceAssessment,
  model: RiskScoringModel = RISK_SCORING_MODEL_V1,
): RiskScoreResult
```

`resilience` comes from `ResilienceAnalyzerService.analyze(functionConfig,
dependencies)` — see "Resilience control detection" above.

Every method on `RiskEngineService` is a pure function of its arguments —
no AWS calls, no shared mutable state, no randomness, and (per spec) no LLM
anywhere in the numeric path — so calling `score()` twice with the same
inputs always returns the identical result (asserted directly in the test
suite).

## Status in this repository

Fully implemented and unit-tested:
- `backend/src/models/risk-scoring-config.model.ts` — the weights/thresholds schema.
- `backend/src/config/risk-scoring-model.ts` — the concrete, versioned `v1.0.0` instance (its factor-sum-to-100 and tier-partition invariants are enforced by `tests/unit/config/risk-scoring-model.test.ts`).
- `backend/src/services/risk-scoring/classify-risk-tier.ts` — the score→tier lookup.
- `backend/src/models/risk-result.model.ts` — `RiskScoreResult`/`RiskFactor`, with `overallRiskScore`, `riskLevel`, `maxContribution`, and `resilienceMechanisms`.
- `backend/src/models/resilience.model.ts` — `ResilienceControl`/`ResilienceAssessment` (`implementedControls`/`missingControls`).
- `backend/src/services/resilience/` — the 6 modular control detectors.
- `backend/src/services/resilience-analyzer.service.ts` — the detector registry/coordinator.
- `backend/src/services/risk-engine.service.ts` — the full engine: all 12 factors, deterministic assembly, tier classification.

Not yet done: wiring `RiskEngineService`/`ResilienceAnalyzerService` into an actual analysis handler/pipeline.
