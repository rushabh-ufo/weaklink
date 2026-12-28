# Analysis workflow orchestration — design & implementation

Full design: [`design/DESIGN.md`](design/DESIGN.md) §5 ("Risk analysis pipeline") and
§5.1 ("Scan-level aggregation"). Related references:
[`risk-scoring.md`](risk-scoring.md), [`ai-risk-analysis.md`](ai-risk-analysis.md),
[`dependency-discovery.md`](dependency-discovery.md),
[`observability.md`](observability.md) (the structured logs and CloudWatch
metrics this workflow emits).

**Status:** implemented — `AnalysisOrchestratorService`
(`backend/src/services/analysis-orchestrator.service.ts`); comprehensive unit
tests in `backend/tests/unit/services/analysis-orchestrator.service.test.ts`.
In the target architecture (design/DESIGN.md §1) this workflow runs inside a Step
Functions Distributed Map, one execution per function; this service's
in-process, bounded-concurrency loop is a stand-in until that orchestration
exists, and is written so the per-function pipeline it runs
(`analyzeFunction`) could be lifted into a Step Functions task with minimal
change.

## Wiring: how `runAnalysis` actually gets called

`POST /analysis` (`start-analysis` handler) writes the `PENDING` job record,
then asynchronously invokes a second Lambda — `run-analysis-worker`
(`backend/src/handlers/run-analysis-worker.ts`), **not** exposed via API
Gateway — via `LambdaClient`/`InvokeCommand` with
`InvocationType: 'Event'`: AWS accepts the invocation and `start-analysis`
returns its `202` immediately, without waiting for the worker to run. The
worker loads the job back by id (`AnalysisRepository.getAnalysisJob`) and
calls `AnalysisOrchestratorService.runAnalysis(job)`.

This two-Lambda split exists because API Gateway/Lambda handlers run under a
short timeout (`template.yaml`'s `Globals.Function.Timeout`, 10s) — nowhere
near enough for a full account scan — while `RunAnalysisWorkerFunction` is
configured with `Timeout: 900` (15 minutes, the Lambda maximum) and more
memory. It's an interim stand-in for the target Step Functions Distributed
Map: `start-analysis`'s contract ("persist a job, hand it to something that
runs it") doesn't change when that later replaces the worker invocation.

`start-analysis` treats a failure to *trigger* the worker (bad IAM, the
Lambda API throttling, misconfiguration) as non-fatal to the request: the job
record was already durably written, so the `202` still reflects a real,
queryable job — it just logs the failure and leaves the job `PENDING`
instead of failing the whole request. Similarly, if `runAnalysis` itself
throws (it shouldn't — see "Per-function failure isolation" below), the
worker catches that and marks the job `FAILED` rather than leaving it stuck
`RUNNING` with nothing watching it.

`RUN_ANALYSIS_WORKER_FUNCTION_NAME` (env var on `StartAnalysisFunction`,
set by `template.yaml` to `!Ref RunAnalysisWorkerFunction`) is how
`start-analysis` finds the worker's function name; a `LambdaInvokePolicy`
scoped to that one function is the only IAM permission it needs for this.

`run-analysis-worker` picks between two `AnalysisOrchestratorService`
instances per job — real AWS-calling dependencies, or a fixed synthetic
dataset's — based on `job.options?.demo`; see [`demo-mode.md`](demo-mode.md).

## What it does

`AnalysisOrchestratorService.runAnalysis(job: AnalysisJob)` runs the complete
workflow for one analysis:

1. Marks the job `RUNNING` and persists it.
2. **Iterates every region in `job.regions`** — for each one: discover Lambda
   functions -> discover dependencies -> collect metrics (see "Multi-region"
   below). One region's discovery failing outright doesn't abort the
   others — it's isolated the same way one function's failure already is
   (spec FR-OPS-4): logged, that region contributes nothing, and the loop
   moves on. Only when *every* configured region's discovery fails is there
   nothing left to analyze at all.
3. For every function discovered in every region, with a bounded concurrency
   (`functionConcurrency`, default 5, mirroring `LambdaDiscoveryService`'s
   own bound), the same per-function pipeline as design/DESIGN.md §5:
   - Discover triggers and downstream dependencies (`DependencyDiscoveryService`).
   - Retrieve Lambda metrics (`CloudWatchService`).
   - Retrieve dependency metrics (`DependencyHealthService`).
   - Detect resilience mechanisms (`ResilienceAnalyzerService`).
   - Calculate the deterministic risk score (`RiskEngineService`).
   - Generate AI recommendations (`AiRiskAnalysisService`).
   - Store that function's `FunctionAnalysisResult` immediately
     (`AnalysisRepository.putFunctionAnalysisResult`) — each function's
     result is durable as soon as it's ready, not held in memory until the
     whole job finishes.
4. Builds the account-wide dependency graph — spanning every region the job
   covered — from every function's discovered dependencies and (where
   available) risk tier, and stores it (`AnalysisRepository.putDependencyGraph`)
   — design/DESIGN.md §5.1's Aggregate + Rollup step.
5. Finalizes the job: `status` becomes `COMPLETED` (no function or region
   failures), `PARTIAL` (some functions failed, or at least one region's
   discovery failed, but at least one function still succeeded), or `FAILED`
   (nothing succeeded at all — every function failed, or every region's
   discovery failed), with `totalFunctions` / `completedCount` /
   `failedCount` set accordingly (summed across every region), then persists
   and returns the final `AnalysisJob`.

## Multi-region

`job.regions: string[]` — how a caller configures which regions this
analysis covers (`POST /analysis`'s `regions` field; see
[`api-contract.md`](api-contract.md)) — is required and non-empty; every
element is validated the same way a single region is
(`utils/request-validation.ts`'s `requireRegions`).

`AnalysisOrchestratorService` constructs one region-scoped instance each of
`LambdaDiscoveryService`, `DependencyDiscoveryService`, `CloudWatchService`,
and `ResilienceAnalyzerService` per region in the loop — each of their AWS
SDK clients is constructed with that region explicitly (`new LambdaClient({
region, credentials: targetEnvironmentCredentials() })`, and so on), rather
than relying on the calling Lambda's own default region. `DependencyHealthService`
needs no such per-region construction: it already resolves each dependency's
region independently from that dependency's own ARN (a queue in one region
can be read by a function in another), so it's shared across the whole job
regardless of how many regions `job.regions` lists.

Test overrides (`AnalysisOrchestratorDependencies`'s `lambdaDiscovery`/
`dependencyDiscovery`/`cloudWatch`/`resilienceAnalyzer`) are the one
exception: when explicitly injected, the *same* override instance is reused
for every region rather than constructed fresh — a test mock doesn't care
which region it's asked about, so there's nothing to gain from per-region
instances there, and it keeps every existing single-region test working
unchanged.

## Per-function failure isolation

A failure analyzing one function is caught, logged, and turned into that
function's own result — it never aborts the loop (spec FR-OPS-4). (This is
also why `run-analysis-worker`'s own top-level `catch` around `runAnalysis`
should, in practice, never fire — every failure mode below is already
handled without `runAnalysis` throwing.)

- **Before a risk score exists** (dependency-health lookup, metrics fetch,
  resilience detection, or risk scoring itself throws): the function is
  recorded `analysisStatus: 'FAILED'` with `errorReason` set, `dependencies`
  set to whatever was discovered (possibly empty), and no `risk` — there's
  nothing valid to report. Counted in the job's `failedCount`.
- **After a risk score exists, but AI recommendation generation throws**:
  the function is recorded `analysisStatus: 'PARTIAL'` — the deterministic
  `risk` is kept and stored (it's still fully valid and doesn't depend on
  AI), only `aiAnalysis` is absent. Counted in the job's `completedCount`,
  since a usable risk score was produced. In practice this should be rare:
  `AiRiskAnalysisService` already falls back to its own deterministic
  template on any Bedrock failure and is designed to never throw — this
  catch only guards against something unexpected (a bug, a misconfigured
  client) rather than ordinary Bedrock unavailability.
- **Dependency discovery itself throwing** is treated even more leniently:
  `DependencyDiscoveryService` already isolates each of its own resolvers'
  failures internally and, in practice, never throws. If it somehow did, the
  orchestrator logs it and continues that function through the rest of the
  pipeline with zero known dependencies, rather than failing the function
  outright — a function with no discoverable dependencies is a valid (if
  uninteresting) state, not an error.
- **Storing a result failing** (e.g. a throttled `PutItem`) is also caught
  per function: logged, and that function counts toward `failedCount` even
  though its computation succeeded, since it was never durably recorded.

## Logging

Every stage logs its own progress on success and its own error on failure,
scoped by `analysisId` and (for per-function stages) `functionArn`, using the
shared `logger` (`backend/src/utils/logger.ts`) — e.g. `Discovered triggers`,
`Retrieved Lambda metrics`, `Calculated deterministic risk score`,
`Function analysis failed before a risk score could be produced`,
`Stored analysis result`. `Analysis started` and `Analysis finished` bracket
the whole run.

## The dependency graph

Built once, after every function has gone through the pipeline
(`buildDependencyGraph`), matching the shape in
[`api-contract.md`](api-contract.md)'s `GET /analysis/{analysisId}/graph`:

- One `LAMBDA` node per analyzed function (`id` = ARN, `label` = function
  name, `riskTier` present only if that function was successfully scored).
- One node per distinct dependency `targetId` — typed `LAMBDA` if the
  dependency's own `targetType` is `LAMBDA` (a function calling another
  function), `AWS_SERVICE` otherwise, carrying that `targetType` as
  `serviceType` (e.g. `SQS`, `DYNAMODB`) so a UI can render a distinct node
  type per AWS service rather than one generic shape — labeled with a short,
  human-readable suffix derived from the ARN.
- One edge per `DependencyRecord`: for an `INBOUND_TRIGGER`, the edge points
  from the trigger to the function (`source` = trigger, `target` = function,
  matching the direction data flows); for an `OUTBOUND_CALL`, from the
  function to the target.

Every node also carries `accountId`/`region` (`DependencyGraphNode.accountId`/
`.region`, always present) — essential once a job (or, later, a cross-account
campaign) can span more than one region or account, so a node's location is
never ambiguous. For an analyzed function's own `LAMBDA` node, that's exactly
`job.accountId` and the region `runAnalysis`'s loop was iterating when it
discovered that function — both known with certainty, no parsing needed. For
a dependency target node, it's parsed from the target's own ARN
(`utils/arn-location.ts`) — a dependency isn't guaranteed to live in the same
region as the function referencing it (e.g. a cross-region EventBridge rule
target) — falling back to the discovering function's own account/region only
for the handful of ARN shapes that don't encode a region/account at all (S3
bucket ARNs, notably: `arn:aws:s3:::my-bucket`).

Graph construction and storage never fail the job — an error here is logged
and the job still finalizes.

## Wiring Bedrock per job

`AnalysisOrchestratorDependencies` takes `narrativeModelClient` (a
`NarrativeModelClient`, e.g. `BedrockNarrativeClient`) and `bedrockModelId`,
both defaulted from `ApplicationConfig.bedrockModelId`
(`BEDROCK_MODEL_ID`) when not explicitly injected. For each job, the
orchestrator only actually uses that model client — via a freshly
constructed `AiRiskAnalysisService` — when the job's own
`AnalysisOptions.enableNarrative` is `true` *and* a model client is
configured; otherwise every function gets `AiRiskAnalysisService`'s
deterministic template analysis. This is the first place
`enableNarrative`/`bedrockModelId` are actually consumed — see
[`ai-risk-analysis.md`](ai-risk-analysis.md) for what the two paths produce.

An `aiRiskAnalysis` override can also be injected directly (used one
pre-built `AiRiskAnalysisService` for every function regardless of
`enableNarrative`) — mainly a testing seam, not intended for production use.

## Data model additions

- `FunctionAnalysisResult.risk` and `.aiAnalysis`
  (`backend/src/models/analysis.model.ts`) are now optional, reflecting the
  `FAILED`/`PARTIAL` states above — `Recommendation`/`recommendations` (the
  still-unimplemented deterministic `RecommendationService`'s output type)
  was removed from this model in the same change, since nothing produces it
  yet and `aiAnalysis.recommendations` is what the orchestrator actually
  populates.
- `DependencyGraph`/`DependencyGraphNode`/`DependencyGraphEdge`
  (`backend/src/models/dependency-graph.model.ts`) are new, matching
  `api-contract.md`'s graph shape.
- `FunctionAnalysisResult` also gained `metrics` (`FunctionMetricsSummary`,
  relocated to `models/lambda-metrics.model.ts` so this model file — which
  must not depend on a service — can reference it; re-exported from
  `cloudwatch.service.ts` for backward compatibility) and `dependencyHealth`
  (`DependencyHealthSnapshot[]`), both populated by the orchestrator once
  they're successfully fetched — previously these were computed (to feed
  risk scoring and the AI analysis) but then discarded rather than stored.
- `AnalysisRepository` gained the full read surface this workflow's output
  needs — see [`persistence.md`](persistence.md) for the complete key design:
  `getFunctionAnalysisResult` (one function, `GetItem`),
  `getFunctionAnalysisResults` (every function, `Query`), `getRiskSummaries`
  (projected `Query`), `putDependencyGraph`/`getDependencyGraph`, and
  `listAnalysisJobs`/`getLatestAnalysisJob` (both via a new GSI2, time-ordered).
