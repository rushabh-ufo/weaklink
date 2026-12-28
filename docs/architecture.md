# Architecture — Weaklink

This page describes how Weaklink is built today. The target design it was
built against (component architecture, request flow, data model, security
model, IAM permissions, scalability, and the multi-account extension) is in
[`design/DESIGN.md`](design/DESIGN.md), with the original requirements in
[`design/SPECIFICATION.md`](design/SPECIFICATION.md). The build is simpler
than that design in places. The table under "Where things will land later"
maps each part of the design to its current status.

## Two independent applications, one HTTP contract

```
React Frontend
      │
      │ HTTPS REST API  (contract: docs/api-contract.md)
      ▼
Amazon API Gateway
      │
      ▼
Node.js AWS Lambda Backend
```

- `backend/` — Node.js 22 + TypeScript, deployed via AWS SAM (`template.yaml`). Owns
  API Gateway, the Lambda handlers, the DynamoDB analysis-results table, and
  the IAM roles those Lambdas run as — see [`infrastructure.md`](infrastructure.md).
- `frontend/` — React + TypeScript + Vite, built to static assets (`frontend/dist/`)
  and deployed to an S3 bucket **outside** of this repository's SAM template.
- The only thing connecting them at build/runtime is the HTTP contract in
  [`api-contract.md`](api-contract.md) and the `VITE_API_BASE_URL` environment
  variable the frontend uses to find the backend. Neither imports the other's code.

## Current implementation phase

The full analysis pipeline is implemented end to end, not just the
skeleton it started as: `LambdaDiscoveryService`,
`DependencyDiscoveryService`, `CloudWatchService`, `DependencyHealthService`,
`ResilienceAnalyzerService`, `RiskEngineService`, and `AiRiskAnalysisService`
are all real, tested business logic — and `AnalysisOrchestratorService` now
composes all of them into the full per-function workflow, persisting results
via `AnalysisRepository` (DynamoDB — see [`persistence.md`](persistence.md)).
The **read side** of the
`/analysis*` API is wired to that repository (`list-analyses`,
`get-analysis`, `get-functions`, `get-function-details`, `get-risks`,
`get-dependency-graph`); `POST /analysis` (`start-analysis`) writes a
`PENDING` job record and then asynchronously invokes `run-analysis-worker` —
a second Lambda, not exposed via API Gateway, with a 15-minute timeout — to
actually run `AnalysisOrchestratorService.runAnalysis` (see
[`analysis-orchestration.md`](analysis-orchestration.md#wiring-how-runanalysis-actually-gets-called)).
That two-Lambda split is itself an interim stand-in for the target Step
Functions Distributed Map orchestration, which is not yet built. The
deterministic rule-based recommendation engine (`RecommendationService`) is
the one piece of `design/DESIGN.md` §4–§8 still **not implemented** (still throws
`not implemented yet`).

A **demo mode** (`options.demo: true` on `POST /analysis`) runs this same
pipeline — including the real, unmodified `RiskEngineService` and
`AiRiskAnalysisService` — against a fixed, hand-authored synthetic dataset
instead of a real AWS account, so the product can be tried or demoed without
provisioning a target environment first — see [`demo-mode.md`](demo-mode.md).

## Where things will land later

| design/DESIGN.md concept | Status | Not yet built |
|---|---|---|
| Step Functions scan orchestration | `POST /analysis` writes a `PENDING` job, then asynchronously invokes `run-analysis-worker` (a second Lambda, `InvocationType: 'Event'`) to run it | Async Step Functions execution, Distributed Map over functions, in place of `run-analysis-worker`'s in-process concurrency bound |
| Lambda discovery / config fetch | **Implemented** — `LambdaDiscoveryService` (`ListFunctions` + `GetFunction`, paginated, bounded-concurrency, env var redaction); called from `run-analysis-worker` via `AnalysisOrchestratorService`, using `sts:AssumeRole`-derived credentials for a separate `TargetEnvironmentInspectionRole` (same-account today, granted the read-only action set design/DESIGN.md §10.1 defines) rather than the worker's own execution-role credentials — see [`infrastructure.md`](infrastructure.md) | Pointing that same `AssumeRole` at a role in a genuinely separate target account (plus an `ExternalId` condition) |
| Dependency resolution | **Implemented (both directions + optional source-code scan)** — `DependencyDiscoveryService` + modular `triggers/` registry (inbound: event source mappings + resource-policy-derived S3/SNS/EventBridge/API Gateway) + `dependencies/` registry (outbound: IAM policy scan, env var pattern match, invoke/failure destinations, and an off-by-default source-code AWS SDK call detector); called from `run-analysis-worker` via `AnalysisOrchestratorService` | Step Functions inbound resolver, see [`dependency-discovery.md`](dependency-discovery.md) |
| CloudWatch metrics (the analyzed function itself) | **Implemented** — `CloudWatchService` (batched `GetMetricData`, configurable window defaulting to 24h, errorRate/throttleRate, p95 duration "where available", zero-invocation handling); called from `run-analysis-worker` via `AnalysisOrchestratorService` | — |
| Dependency health signals | **Implemented ("where meaningful")** — `DependencyHealthService`: SQS, DynamoDB, API Gateway, Lambda-dependency, and Step Functions health metrics from each resource's own CloudWatch namespace, batched per region, per-metric `UNAVAILABLE` marking rather than failing the scan; called from `run-analysis-worker` via `AnalysisOrchestratorService` | S3/SNS/EventBridge/Kinesis/Secrets Manager/SSM health specs (registry designed to add these later), see [`dependency-discovery.md`](dependency-discovery.md) |
| Risk scoring | **Implemented** — `RiskEngineService` computes all 12 weighted factors deterministically against the versioned `RiskScoringModel` (`risk-scoring-model.ts`); `ResilienceAnalyzerService` detects 9 resilience controls (Lambda DLQ/destinations/async-retry-config, SQS redrive policy, event source mapping and EventBridge retry config, reserved concurrency, Step Functions retry/catch) via a modular detector registry, producing `implementedControls`/`missingControls` as direct input to the engine; comprehensive tests including LOW/MEDIUM/HIGH/CRITICAL end-to-end scenarios — see [`risk-scoring.md`](risk-scoring.md); called from `run-analysis-worker` via `AnalysisOrchestratorService` | — |
| Recommendations (deterministic) | `RecommendationService` (throws) | Rule-based recommendation table |
| AI risk-analysis (Bedrock narrative) | **Implemented** — `AiRiskAnalysisService` takes the already-locked `RiskScoreResult` and returns a validated, structured analysis (`summary`, `failureScenarios`, `recommendations` — each with `severity`/`affectedDependency`/`suggestedAWSService`/`reason`); never computes or alters the score/tier itself (only echoes them) — see [`ai-risk-analysis.md`](ai-risk-analysis.md); called from `run-analysis-worker` via `AnalysisOrchestratorService`, but only produces a narrative (rather than the deterministic template) once `BEDROCK_MODEL_ID`/`bedrock:InvokeModel` are wired into `template.yaml` | Wiring into the Narrative Generator Lambda / Step Functions pipeline; a pinned `BEDROCK_MODEL_ID` and `bedrock:InvokeModel` IAM policy in `template.yaml` |
| Analysis workflow orchestration | **Implemented** — `AnalysisOrchestratorService` iterates every region in `job.regions`, running the full per-function pipeline (dependency discovery → Lambda metrics → dependency metrics → resilience detection → risk scoring → AI recommendations → storage) for every function discovered in each one, then builds and stores the account-wide dependency graph and finalizes the job; one function failing (or one region's discovery failing) is caught, logged, and isolated without stopping the rest — see [`analysis-orchestration.md`](analysis-orchestration.md); `runAnalysis` is invoked by `run-analysis-worker`, itself triggered asynchronously by `POST /analysis` | Running inside Step Functions' Distributed Map instead of an in-process concurrency bound |
| Multi-region | **Implemented** — `regions: string[]` (`POST /analysis`) configures which regions one job covers; `AnalysisOrchestratorService` discovers functions, dependencies, and metrics once per region (region-scoped AWS SDK clients per region), and every `DependencyGraphNode` carries `accountId`/`region` — see [`analysis-orchestration.md`](analysis-orchestration.md#multi-region) | Multi-*account* campaigns aggregating several jobs (design/DESIGN.md §13) |
| DynamoDB persistence | **Implemented** — `AnalysisRepository`: `AnalysisJob`, `FunctionAnalysisResult` (Lambda metadata, dependencies, metrics, dependency health, risk score, AI recommendations), and `DependencyGraph`, keyed so list/latest/all-risks/one-function-detail are each a single `GetItem` or `Query` (a GSI for time-ordered scan history, a `ProjectionExpression` for the risk-summary view) — never a `Scan`; wired to `list-analyses`, `get-analysis`, `get-functions`, `get-function-details`, `get-risks`, `get-dependency-graph` — see [`persistence.md`](persistence.md) | GSI1 (reserved for a future top-N risk-ranking view); TTL/retention policy for old analyses; S3 offload for oversized items (design/DESIGN.md §6.2) |
| Cross-account access | Same-account interim shape **implemented** — `TargetEnvironmentInspectionRole`, assumed via `sts:AssumeRole`, deliberately separate from the worker's own execution-role permissions; the standalone, `ExternalId`-gated customer-deployable role template also already exists (`backend/target-account-role.yaml`) — see [`infrastructure.md`](infrastructure.md), [`target-account-role.md`](target-account-role.md) | Choosing the inspection role per analyzed account (today it's fixed by `template.yaml`, and `POST /analysis` rejects any other account), passing each account's `ExternalId` when assuming it, and storing/rotating those IDs; a StackSet for onboarding many accounts at once (design/DESIGN.md §13) |
| Frontend dashboard | **Implemented** — summary cards + a sortable/filterable function table (`DashboardPage`), an interactive account-wide dependency graph (`GraphPage`, `@xyflow/react`, filterable by risk level, click a Lambda node for a risk/error-rate/dependencies/recommendations panel), and a function detail page (`FunctionDetailPage`, including its own local dependency graph and a risk-factor breakdown ranked by contribution) — all routed with `react-router-dom`; starting a new analysis (real or demo) from the dashboard, with live progress until it finishes | CSV/HTML export |
| Observability (the analyzer's own operational health) | **Implemented** — structured logs (`utils/logger.ts`) and 8 CloudWatch custom metrics via Embedded Metric Format (`utils/metrics.ts`, no `cloudwatch:PutMetricData` permission needed): `AnalysisStarted`/`AnalysisCompleted`/`AnalysisFailed`/`AnalysisDuration` (job-level), `FunctionsAnalyzed`/`DependenciesDiscovered`/`AIAnalysisFailures` (per-function), `AWSAPIErrors` (region/function/job-level, tagged by `Source`) — see [`observability.md`](observability.md) | CloudWatch dashboards/alarms built on top of these metrics (not part of this template) |
