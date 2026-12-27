# Observability — structured logs & CloudWatch metrics

Related references: [`analysis-orchestration.md`](analysis-orchestration.md)
(the workflow these metrics instrument), [`infrastructure.md`](infrastructure.md)
(the IAM/log-group setup this relies on).

**Status:** implemented — `backend/src/utils/metrics.ts`, instrumented
throughout `AnalysisOrchestratorService` and the two handlers that trigger
and run it (`start-analysis`, `run-analysis-worker`); comprehensive unit
tests in `backend/tests/unit/utils/metrics.test.ts` and the `metrics`
describe block in `backend/tests/unit/services/analysis-orchestrator.service.test.ts`.

## How it works: CloudWatch Embedded Metric Format (EMF)

Every metric below is emitted via `recordMetric()`, which writes **one**
structured JSON line to stdout per data point. That line is simultaneously:

- a normal structured log entry (`level`, `message`, `timestamp`, plus
  whatever context fields were passed) — searchable in CloudWatch Logs
  Insights exactly like every other log line `utils/logger.ts` produces, and
- a CloudWatch **Embedded Metric Format** payload (the `_aws` block) — the
  CloudWatch Logs service itself parses that block out of the log stream and
  turns it into a real custom metric, with no separate API call.

This is why there's no `cloudwatch:PutMetricData` permission anywhere in
`template.yaml`/`target-account-role.yaml`: the mechanism *is* the log line,
and every Lambda in this stack already has permission to write its own logs.
It also means metrics never add latency or a failure mode of their own — the
same `console.log` that already happens for free.

`recordMetric` is deliberately **not** routed through `logger.ts`: `logger`'s
`LOG_LEVEL` filtering is an operational verbosity knob for debug/info/warn/
error *messages* (turning down noise) — metrics must never silently vanish
because someone lowered log verbosity, so `recordMetric` always writes,
regardless of `LOG_LEVEL`.

## The eight metrics

All in the `Weaklink` CloudWatch namespace.

| Metric | Unit | Meaning | Emitted from |
|---|---|---|---|
| `AnalysisStarted` | Count | One analysis job began | `AnalysisOrchestratorService.runAnalysis`, right after marking the job `RUNNING` |
| `AnalysisCompleted` | Count | One analysis job finished with usable output (`COMPLETED` or `PARTIAL` — see below) | `finalize` |
| `AnalysisFailed` | Count | One analysis job finished with *no* usable output (`FAILED`), or `run-analysis-worker`'s defensive backstop caught something `runAnalysis` itself couldn't | `finalize`; `handlers/run-analysis-worker.ts`'s catch |
| `FunctionsAnalyzed` | Count | One function went through the per-function pipeline (regardless of outcome) | `analyzeFunction`, at both its exit points |
| `DependenciesDiscovered` | Count | How many dependencies were found for one function (the value, not just an increment) | `discoverDependencies`, on success |
| `AWSAPIErrors` | Count | An AWS API call this application makes failed — see "What counts as an AWS API error" below | Several `AnalysisOrchestratorService` catch blocks, `start-analysis`'s worker-invoke catch |
| `AIAnalysisFailures` | Count | AI recommendation generation threw for one function (the deterministic risk score is unaffected — see [`analysis-orchestration.md`](analysis-orchestration.md)) | `analyzeFunction`'s AI-analysis catch |
| `AnalysisDuration` | Milliseconds | Wall-clock time for one whole job, start to finish (every region, every function) | `finalize`, measured from `runAnalysis`'s own start |

### Why `AnalysisCompleted` covers both `COMPLETED` and `PARTIAL`

A `PARTIAL` job (some functions or regions failed, but at least one function
produced a valid risk score) still delivered something an operator or
end-user can act on — it isn't the same kind of failure as `FAILED` (nothing
usable at all). Splitting `COMPLETED` and `PARTIAL` into their own metrics
wasn't asked for and would double the metrics an alarm has to account for
without adding a distinction anyone's asked to alarm on differently;
`totalFunctions`/`completedCount`/`failedCount` (already in every
`AnalysisCompleted`/`AnalysisFailed` log line's context, and in the stored
`AnalysisJob` itself) is where "how partial" lives.

### What counts as an `AWSAPIErrors`

Emitted at the points where an AWS API failure actually affects the job's
outcome — each tagged with a `Source` dimension naming which stage failed:

- `LambdaDiscovery` — one region's Lambda function discovery failed outright.
- `DependencyDiscovery` — a function's dependency-discovery call threw
  (rare — `DependencyDiscoveryService` already isolates its own resolvers'
  failures internally, see [`analysis-orchestration.md`](analysis-orchestration.md)).
- `MetricsOrResilience` — a function's metrics fetch, dependency-health
  fetch, resilience detection, or risk scoring failed (whichever one it was
  is named in the same log line's `error` field).
- `DynamoDB` — a `putAnalysisJob`/`putFunctionAnalysisResult`/
  `putDependencyGraph` call failed. This is the analyzer's own persistence,
  not a call into the account being analyzed — still an "AWS API error" in
  the broad sense the metric name describes.
- `InvokeWorker` — `start-analysis` failed to asynchronously invoke
  `run-analysis-worker` (see [`analysis-orchestration.md`](analysis-orchestration.md#wiring-how-runanalysis-actually-gets-called)).

**Deliberately not separately counted here**: the many individual,
per-resolver AWS API calls inside `triggers/`/`dependencies/`/`resilience/`
(one S3 bucket's notification config being unreadable, one IAM policy fetch
being denied, and so on). Each of those is already caught, logged at `WARN`
with its own descriptive message, and — by design (spec FR-OPS-4) — never
allowed to fail the function's overall analysis; see
[`analysis-orchestration.md`](analysis-orchestration.md)'s "per-function
failure isolation". Counting every one of those into `AWSAPIErrors` too would
make the metric fire constantly in any account with imperfect permissions
(normal and expected — that's exactly what confidence scoring already
accounts for) without giving an operator anything actionable beyond what the
existing per-resolver `WARN` logs (searchable by resolver name in Logs
Insights) already provide. `AWSAPIErrors` instead answers a narrower,
more actionable question: *"did something serious enough happen to affect
this job's own outcome?"*

### Why `AIAnalysisFailures` isn't also counted as `AWSAPIErrors`

They're kept mutually exclusive on purpose — `AIAnalysisFailures` is a
distinctly-named metric precisely so "the AI narrative step had trouble" can
be alarmed on/dashboarded separately from generic AWS API health (Bedrock
failures are also already handled leniently: the deterministic risk score is
never affected, see [`ai-risk-analysis.md`](ai-risk-analysis.md)).

## Dimensions vs. log context — why identifiers never become dimensions

CloudWatch bills and indexes by **dimension combination**: every distinct
value of a dimension creates a brand-new metric time series. `analysisId`
(effectively unique per job), `functionArn`, and `accountId` are unbounded,
high-cardinality identifiers — using any of them as a dimension would create
an unbounded number of metric streams, defeating the entire purpose of a
*metric* (a small number of time series you can graph/alarm on) and running
up cost for no benefit.

So `recordMetric`'s `dimensions` option is reserved for genuinely
low-cardinality values only — today just `Stage` (added automatically to
every metric), `Region` (bounded — AWS has on the order of 30), and `Source`
(a fixed, small set of stage names like `LambdaDiscovery`/`DynamoDB`).
`analysisId`, `accountId`, `region`, and `functionArn` go in `context`
instead — included in the very same log line (so nothing is lost, and
Logs Insights can filter/correlate by them freely), just never listed in the
EMF block's `Dimensions`, so CloudWatch never creates a metric stream per
value.

## Log context: `analysisId`/`accountId`/`region`

Every log line already carried some of this via `utils/logger.ts` before
metrics existed (`analysisId`, `functionArn`, `region` — see
`analysis-orchestrator.service.ts`'s `logCtx`); this work extended it so
`accountId` is included wherever it's available too, and made sure every
metric's log line carries the same identifiers as its neighboring `logger.*`
call at that point in the pipeline:

| Scope | Fields included |
|---|---|
| Job-level (`AnalysisStarted`/`AnalysisCompleted`/`AnalysisFailed`/`AnalysisDuration`) | `analysisId`, `accountId`, `regions` (the job's full list — a job can cover several, see [`analysis-orchestration.md`](analysis-orchestration.md#multi-region)) |
| Region-level (`AWSAPIErrors` from a region discovery failure) | `analysisId`, `accountId`, `region` (the one that failed) |
| Function-level (`FunctionsAnalyzed`, `DependenciesDiscovered`, function-scoped `AWSAPIErrors`, `AIAnalysisFailures`) | `analysisId`, `accountId`, `functionArn`, `region` |

`region` is singular at the region/function level (the one being processed
right then) and plural (`regions`) at the job level (the full configured
list) — matching `AnalysisJob.regions` vs. the loop variable in
`runAnalysis`.
