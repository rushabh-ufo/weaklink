# API Contract — Weaklink

This document is the contract between the independently-maintained `backend/`
and `frontend/` applications. **Both applications define their own TypeScript
models for these shapes; neither imports models from the other.** If this
contract changes, both applications' models must be updated separately.

Base path (local): `http://127.0.0.1:3000` (via `sam local start-api`)
Base path (deployed): the API Gateway stage URL in `template.yaml`'s `ApiUrl` output.

All responses are JSON. All error responses use the envelope:

```json
{ "code": "SOME_ERROR_CODE", "message": "Human-readable description." }
```

CORS: every response includes `Access-Control-Allow-Origin`, configured via the
backend's `AllowedOrigin` SAM parameter — never hard-coded.

Authentication: every endpoint except `GET /health` requires one of the
following, depending on the backend's `AuthMode` parameter:

- `COGNITO`: `Authorization: Bearer <Cognito ID token>`
- `AWS_IAM`: a SigV4 signature

Missing or invalid credentials get `401` (or `403` for an IAM principal
without `execute-api:Invoke`) from API Gateway, before any handler runs.
See [`authentication.md`](authentication.md).

---

## GET /health

Liveness check. No parameters.

**200 OK**
```json
{ "status": "ok" }
```

---

## POST /analysis

Starts a new analysis job for a given AWS account and one or more regions.

**Status:** implemented — records a `PENDING` job, then asynchronously
triggers the discovery/scoring pipeline (`run-analysis-worker`, not exposed
via API Gateway — see
[`analysis-orchestration.md`](analysis-orchestration.md#wiring-how-runanalysis-actually-gets-called)).
The response returns as soon as the job record is created, without waiting
for analysis to finish; poll `GET /analysis/{analysisId}` for `status`.

**Request body**
```json
{
  "accountId": "123456789012",
  "regions": ["us-east-1", "us-west-2"],
  "scope": {
    "namePrefix": "payments-",
    "tags": { "team": "payments" },
    "functionArns": []
  },
  "options": {
    "lookbackDays": 14,
    "includeUnredactedEnvVars": false,
    "enableNarrative": false,
    "demo": false
  }
}
```
`accountId` and `regions` (a non-empty array; duplicates are silently
deduplicated) are required — `regions` is how a caller configures which
regions `AnalysisOrchestratorService.runAnalysis` iterates: discover Lambda
functions -> discover dependencies -> collect metrics, once per region (see
[`analysis-orchestration.md`](analysis-orchestration.md#multi-region)).
`scope` and `options` apply identically across every listed region. `scope`
and `options` themselves are optional.

`options.demo: true` runs the job against a fixed synthetic dataset instead
of a real AWS account — no target-environment credentials needed. When set,
`accountId`/`regions` become optional too, defaulting to a fixed demo
identity when omitted, so `{ "options": { "demo": true } }` alone is a valid
request body. See [`demo-mode.md`](demo-mode.md).

**202 Accepted**
```json
{
  "analysisId": "b3b8f1a0-...-...",
  "accountId": "123456789012",
  "regions": ["us-east-1", "us-west-2"],
  "status": "PENDING",
  "totalFunctions": 0,
  "completedCount": 0,
  "failedCount": 0,
  "createdAt": "2026-09-02T10:00:00.000Z",
  "updatedAt": "2026-09-02T10:00:00.000Z"
}
```

**400 Bad Request** — missing/empty `accountId`/`regions`, an invalid AWS
region in `regions`, or invalid JSON body.

**400 `ACCOUNT_NOT_INSPECTABLE`** — `accountId` isn't the account this
deployment can inspect (the account that owns its inspection role). Until
multi-account support exists, every real scan runs against that one
account, so any other `accountId` would only mislabel the results. Demo
jobs (`options.demo: true`) aren't checked. The message names the account
that is supported:

```json
{ "code": "ACCOUNT_NOT_INSPECTABLE", "message": "This deployment can only analyze AWS account 111122223333, not 999988887777. Analyzing other accounts is not supported yet." }
```

---

## GET /analysis

Lists analysis jobs for an account, most-recent-first (see
[`persistence.md`](persistence.md) for how this stays a single, bounded
`Query` regardless of how many analyses have accumulated). Region is not a
filter here — a job's own `regions` list is one of its fields, not part of
its identity (an analysis can cover several regions in one run).

**Status:** implemented — `AnalysisRepository.listAnalysisJobs`.

**Query parameters:** `accountId` (required), `limit` (optional, default
25), `cursor` (optional, from a previous response's `nextCursor`)

**200 OK**
```json
{
  "items": [ /* AnalysisSummary, see POST /analysis 202 shape */ ],
  "nextCursor": "eyJwayI6Li4ufQ=="
}
```
`nextCursor` is present only when more results exist.

**400 Bad Request** — missing `accountId`.

---

## GET /analysis/{analysisId}

Returns one analysis job's status/progress.

**Path parameters:** `analysisId`
**Query parameters:** `accountId` (required) — required because the job
record's storage key includes it (see [`persistence.md`](persistence.md));
`region` is not a query parameter here for the same reason it isn't on
`GET /analysis` above.

**200 OK** — same shape as `AnalysisSummary` above.

**404 Not Found** — no job with that id for the given account.

---

## GET /analysis/{analysisId}/functions

Lists the functions covered by an analysis — everything the dashboard's
summary table needs (runtime, dependency count/types, error and throttle
rate, risk tier/score) in one call.

**Status:** implemented — `AnalysisRepository.getFunctionAnalysisResults`
(one `Query` against the analysis's own partition — see
[`persistence.md`](persistence.md)); every field below is already present on
the `FunctionAnalysisResult` that one `Query` reads, so this list costs
nothing beyond that single read.

**Path parameters:** `analysisId`

**Query parameters (optional filters):** `riskLevel` (comma-separated
`RiskTier` values), `service` (comma-separated `DependencyTargetType`
values — matches a function with at least one dependency of that type, in
either direction), `runtime` (comma-separated exact runtime identifiers).
Multiple parameters combine with AND; values within one parameter combine
with OR.

**200 OK**
```json
{
  "analysisId": "b3b8f1a0-...-...",
  "items": [
    {
      "functionArn": "arn:aws:lambda:us-east-1:123456789012:function:my-fn",
      "functionName": "my-fn",
      "analysisStatus": "COMPLETE",
      "runtime": "nodejs22.x",
      "dependencyCount": 3,
      "dependencyTargetTypes": ["SQS", "DYNAMODB"],
      "errorRatePercent": 2.5,
      "throttleRatePercent": 0,
      "riskTier": "HIGH",
      "riskScore": 78
    },
    {
      "functionArn": "arn:aws:lambda:us-east-1:123456789012:function:other-fn",
      "functionName": "other-fn",
      "analysisStatus": "FAILED",
      "runtime": "python3.13",
      "dependencyCount": 0,
      "dependencyTargetTypes": [],
      "errorRatePercent": null,
      "throttleRatePercent": null
    }
  ]
}
```
`riskTier`/`riskScore` are present only when `analysisStatus` is `COMPLETE`
or `PARTIAL` — a `FAILED` function has no risk score to report.
`errorRatePercent`/`throttleRatePercent` are `null` when metrics weren't
retrieved (`FAILED`) or the function had no invocations in the lookback
window (division by zero has nothing meaningful to report — not a healthy 0%).

---

## GET /analysis/{analysisId}/functions/{functionArn}

Full detail for one function: configuration, dependencies, metrics,
dependency health, risk score breakdown, and AI recommendations.

**Status:** implemented — `AnalysisRepository.getFunctionAnalysisResult`, a
direct `GetItem` by (analysisId, functionArn) — see
[`persistence.md`](persistence.md). `functionArn` is the function's full ARN;
URL-encode it if it contains characters that require it.

**Path parameters:** `analysisId`, `functionArn`

**200 OK** — the stored `FunctionAnalysisResult`
(`backend/src/models/analysis.model.ts`):
```json
{
  "analysisId": "b3b8f1a0-...-...",
  "functionArn": "arn:aws:lambda:us-east-1:123456789012:function:my-fn",
  "functionName": "my-fn",
  "config": { "runtime": "nodejs22.x", "memorySizeMb": 256, "timeoutSeconds": 10, "...": "the full LambdaFunctionConfig" },
  "dependencies": [
    { "targetType": "SQS", "targetId": "arn:aws:sqs:us-east-1:123456789012:orders-queue", "direction": "INBOUND_TRIGGER", "confidence": "HIGH", "discoveryMethods": ["EVENT_SOURCE_MAPPING"] }
  ],
  "metrics": { "status": "OK", "hasInvocations": true, "errorRatePercent": 2.5, "...": "the full FunctionMetricsSummary" },
  "dependencyHealth": [ { "targetType": "SQS", "targetId": "...", "metrics": ["..."] } ],
  "risk": { "overallRiskScore": 78, "riskLevel": "HIGH", "scoringModelVersion": "1.0.0", "factorBreakdown": ["..."] },
  "aiAnalysis": { "summary": "...", "failureScenarios": ["..."], "recommendations": ["..."], "narrativeSource": "template" },
  "analysisStatus": "COMPLETE"
}
```
`metrics`/`dependencyHealth`/`risk`/`aiAnalysis` follow the same
optionality as `analysisStatus` (see `analysis-orchestration.md`'s
"per-function failure isolation"): a `FAILED` function has none of them (plus
`errorReason`); a `PARTIAL` function has everything except `aiAnalysis`.

**404 Not Found** — no stored result for that (analysisId, functionArn).

---

## GET /analysis/{analysisId}/graph

Dependency graph for the analysis (nodes = functions + AWS service targets, edges = dependencies).

**Status:** implemented — `AnalysisRepository.getDependencyGraph` (a direct
`GetItem` — see [`persistence.md`](persistence.md)). Returns an empty graph
(not a 404) when the analysis hasn't reached the graph-building stage yet.

**Path parameters:** `analysisId`

**200 OK**
```json
{
  "analysisId": "b3b8f1a0-...-...",
  "nodes": [
    { "id": "arn:aws:lambda:us-east-1:123456789012:function:my-fn", "type": "LAMBDA", "label": "my-fn", "accountId": "123456789012", "region": "us-east-1", "riskTier": "HIGH" },
    { "id": "arn:aws:sqs:us-west-2:123456789012:orders-queue", "type": "AWS_SERVICE", "serviceType": "SQS", "label": "orders-queue", "accountId": "123456789012", "region": "us-west-2" }
  ],
  "edges": [
    { "source": "arn:aws:sqs:us-west-2:123456789012:orders-queue", "target": "arn:aws:lambda:us-east-1:123456789012:function:my-fn", "direction": "INBOUND_TRIGGER" }
  ]
}
```
`serviceType` (one of `DependencyTargetType` — `S3`, `DYNAMODB`, `SQS`, `SNS`,
`EVENTBRIDGE`, `API_GATEWAY`, `STEP_FUNCTIONS`, etc.) is present only on
`AWS_SERVICE` nodes, letting a UI render a distinct node type per service; a
`LAMBDA` node never has it (`type` alone already says everything needed).
`accountId`/`region` are always present on every node — for a multi-region
analysis (`POST /analysis`'s `regions`), a dependency isn't guaranteed to be
in the same region as the function referencing it (the example above shows a
function in `us-east-1` triggered by a queue in `us-west-2`); see
[`analysis-orchestration.md`](analysis-orchestration.md#the-dependency-graph).

---

## GET /analysis/{analysisId}/risks

Lists risk scores for all successfully-scored functions in an analysis (a
flattened view distinct from `/functions`, intended for the account-wide risk
summary/top-N view).

**Status:** implemented — `AnalysisRepository.getRiskSummaries` (a
projected `Query` that reads only the risk-summary fields — see
[`persistence.md`](persistence.md)).

**Path parameters:** `analysisId`

**200 OK**
```json
{
  "analysisId": "b3b8f1a0-...-...",
  "items": [
    { "functionArn": "...", "functionName": "my-fn", "riskTier": "HIGH", "riskScore": 78 }
  ]
}
```
A function whose `analysisStatus` is `FAILED` is omitted — it has no risk
score.

---

## Change process

1. Propose the change here first (this file is the source of truth for the shape).
2. Update `backend/src/models/*.ts` to match.
3. Update `frontend/src/models/*.ts` to match.
4. Update the relevant handler(s)/service(s) in each app independently — do not
   introduce a shared types package to "simplify" step 2/3; the two applications
   are intentionally decoupled (see root `README.md`).
