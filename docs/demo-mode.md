# Demo mode — design & implementation

Related references: [`analysis-orchestration.md`](analysis-orchestration.md)
(the orchestrator demo mode reuses unmodified), [`risk-scoring.md`](risk-scoring.md)
(the engine every demo fixture is scored by), [`api-contract.md`](api-contract.md)
(`POST /analysis`'s `options.demo` field).

**Status:** implemented — `backend/src/demo/demo-fixtures.ts`,
`backend/src/demo/demo-services.ts`; wired into `start-analysis` and
`run-analysis-worker`. Unit tests: `backend/tests/unit/demo/demo-fixtures.test.ts`,
`backend/tests/unit/demo/demo-services.test.ts`,
`backend/tests/unit/handlers/start-analysis.test.ts`,
`backend/tests/unit/handlers/run-analysis-worker.test.ts`.

## What it's for

Demo mode runs the full analysis pipeline — discovery, dependency resolution,
metrics, resilience detection, risk scoring, AI recommendations, persistence —
against a fixed, hand-authored synthetic dataset instead of a real AWS
account. No AWS credentials, `TargetEnvironmentRoleArn`, or network access to
a target environment are needed: it's how the product can be tried,
demoed, or tested end-to-end without provisioning ten real Lambda functions
and their dependencies first.

The one thing demo mode does **not** fake is the risk engine itself:
`RiskEngineService` and `AiRiskAnalysisService` run completely unmodified,
on whichever data was "discovered" — real or demo. A demo job's risk scores
are not hardcoded anywhere; they're the real engine's actual output against
realistic input data (see "Fixtures are graded, not asserted" below).

## How to start a demo job

```
POST /analysis
{ "options": { "demo": true } }
```

`accountId`/`regions` are optional in this shape — when omitted, they default
to a fixed demo identity (`DEMO_ACCOUNT_ID = '123456789012'`,
`DEMO_REGION = 'us-east-1'`, both exported from `demo/demo-fixtures.ts`) so
this minimal body alone is enough. Supplying `accountId`/`regions` explicitly
still works and is validated the normal way (`requireAccountId`/
`requireRegions`) even with `demo: true` — useful for labeling a demo job
under a different account/region than the fixtures' own fixed ARNs, which
never change regardless of what the job record says.

The rest of the request/response shape (job polling via
`GET /analysis/{analysisId}`, `GET /analysis/{analysisId}/functions`, etc.) is
identical to a real analysis — see [`api-contract.md`](api-contract.md). A
demo job looks, from the API's perspective, exactly like a very fast real one.

## Architecture: five injected interfaces, one unmodified orchestrator

`AnalysisOrchestratorService` (`backend/src/services/analysis-orchestrator.service.ts`)
never contains an `if (demo)` branch anywhere in its own logic. Instead, its
constructor-injected dependencies (`AnalysisOrchestratorDependencies`) are
typed as five minimal interfaces rather than concrete service classes:

- `LambdaDiscoverer` — `discoverFunctions(scope?, options?)`
- `DependencyDiscoverer` — `resolveDependencies(functionConfig, options?)`
- `MetricsProvider` — `getFunctionMetrics(identity, options?)`
- `DependencyHealthProvider` — `getHealthSnapshots(dependencies, options?)`
- `ResilienceAnalyzer` — `analyze(functionConfig)`

`LambdaDiscoveryService`, `DependencyDiscoveryService`, `CloudWatchService`,
`DependencyHealthService`, and `ResilienceAnalyzerService` (the real,
AWS-calling implementations) satisfy these structurally — no inheritance
relationship needed. `backend/src/demo/demo-services.ts` implements the same
five interfaces with classes that do a synchronous in-memory fixture lookup
instead of calling AWS:

- `DemoLambdaDiscoveryService` — always returns the full fixed fixture list.
- `DemoDependencyDiscoveryService` — looks up the matching fixture by
  `functionArn` and returns its `dependencies`.
- `DemoCloudWatchService` — looks up the matching fixture's `metrics`;
  degrades to an `UNAVAILABLE` summary (mirroring a real metrics-fetch
  failure) for an ARN with no fixture, which should be unreachable in
  practice since every function it's asked about came from
  `DemoLambdaDiscoveryService`'s own list.
- `DemoDependencyHealthService` — pools every fixture's `dependencyHealth`
  snapshots into one map keyed by `targetId`, then returns only the subset
  matching the requested dependencies — mirroring the real
  `DependencyHealthService`'s "only return what's resolvable" behavior.
- `DemoResilienceAnalyzerService` — looks up the matching fixture's
  `resilience` assessment.

`RiskEngineService`, `AiRiskAnalysisService`, `AnalysisRepository`, and the
dependency-graph builder are all unaware any of this exists — they're the
same objects `AnalysisOrchestratorService` already uses for a real job.

### Wiring: which orchestrator instance runs a job

`run-analysis-worker.ts` constructs two `AnalysisOrchestratorService`
instances at module load — `realOrchestrator` (the default AWS-calling
dependencies) and `demoOrchestrator` (all five `Demo*Service` instances) —
and picks between them per job:

```ts
function orchestratorFor(job: AnalysisJob): AnalysisOrchestratorService {
  return job.options?.demo ? demoOrchestrator : realOrchestrator;
}
```

Demo mode's collaborators are pure in-memory lookups with nothing to
construct per-region, unlike the real orchestrator's per-region AWS SDK
clients (see [`analysis-orchestration.md`](analysis-orchestration.md#multi-region))
— so one shared `demoOrchestrator` instance is enough regardless of how many
regions a demo job's `regions` field lists.

## The fixture dataset

`backend/src/demo/demo-fixtures.ts` exports `DEMO_FUNCTION_FIXTURES`: ten
`DemoFunctionFixture` objects, each bundling exactly what a real scan would
have produced for one function — `LambdaFunctionConfig`, `DependencyRecord[]`
(both inbound triggers and outbound calls), `FunctionMetricsSummary`,
`DependencyHealthSnapshot[]`, and `ResilienceAssessment` — shaped identically
to real discovery/metrics/health/resilience output, just hand-authored
instead of fetched from AWS. All ten live in one fixed account/region
(`123456789012`/`us-east-1`) baked into their ARNs.

| # | Function | Pattern | Tier |
|---|---|---|---|
| 1 | `orders-api-create` | API Gateway → Lambda → DynamoDB (write) | LOW |
| 2 | `orders-api-get` | API Gateway → Lambda → DynamoDB (read) | LOW |
| 3 | `image-thumbnail-generator` | S3 → Lambda → DynamoDB | MEDIUM |
| 4 | `order-events-processor` | SQS → Lambda → external processing (no AWS outbound dep) | HIGH |
| 5 | `scheduled-report-export` | EventBridge → Lambda → S3 | MEDIUM |
| 6 | `order-fulfillment-dispatcher` | SQS → Lambda → Lambda (`inventory-updater`) | HIGH |
| 7 | `inventory-updater` | Lambda → DynamoDB (invoked by #6; no discoverable inbound trigger) | LOW |
| 8 | `payment-webhook-handler` | API Gateway → Lambda → DynamoDB + SNS | HIGH |
| 9 | `audit-log-archiver` | EventBridge → Lambda → S3 + DynamoDB | LOW |
| 10 | `legacy-order-sync` | SQS → Lambda → DynamoDB + Lambda + SNS + SSM Parameter | CRITICAL |

This covers every pattern requested for the dataset (API Gateway→Lambda→DynamoDB,
S3→Lambda→DynamoDB, SQS→Lambda→external processing, EventBridge→Lambda→S3,
Lambda→Lambda→DynamoDB) and all four risk tiers.

Two fixtures are deliberately *not* mirror images of each other despite
similar shapes: #7 (`inventory-updater`) has an empty `dependencies` list even
though #6 calls it — a direct same-account `lambda:Invoke` needs no
resource-based policy, so static discovery genuinely cannot see it from the
callee's side. #4 (`order-events-processor`) has zero outbound dependencies
even though it does real work downstream — a call to a third-party
payment/shipping API over plain HTTPS is invisible to AWS-resource-based
discovery. Both are honest gaps in what static analysis can see, not bugs in
the fixture data.

## Fixtures are graded, not asserted

Every fixture's risk-relevant inputs (error rate, throttle rate, dependency
health, resilience controls, timeout/duration ratios, dependency count and
type, single-point-of-failure shape) were hand-computed against the weighted
scoring model (see [`risk-scoring.md`](risk-scoring.md)) to land in a target
tier — but nothing in `demo-fixtures.ts` states or hardcodes a score. Each
fixture's comment records only a *prediction*, and
`demo-fixtures.test.ts` is what actually checks it: it imports the real
`RiskEngineService`, calls `.score()` on each fixture's raw inputs exactly the
way `AnalysisOrchestratorService` would, and asserts the resulting
`riskLevel` matches the predicted tier. If a fixture's inputs don't actually
produce the intended tier, that test — not a hardcoded score anywhere —
catches it.

This also means the dataset self-documents its own reasoning: reading a
fixture's block comment in `demo-fixtures.ts` explains *why* that function
lands where it does, in the same terms the Lambda Risk Detail page uses to
explain a real function's score.

## What demo mode intentionally does not cover

- **Multi-region fan-out**: `DemoLambdaDiscoveryService.discoverFunctions()`
  returns the same ten functions regardless of which region it's asked
  about. A demo job configured with more than one region just "discovers"
  the identical dataset again per region (harmless, not useful) — demo jobs
  are expected to use a single region, which `start-analysis` already
  defaults to when `regions` is omitted.
- **Failure injection**: every fixture's discovery/metrics/health/resilience
  lookup always succeeds (the `UNAVAILABLE`-metrics fallback in
  `DemoCloudWatchService` exists only as a defensive default for an
  unreachable code path, not as a deliberately exercised scenario). Demo mode
  demonstrates realistic *risk* variety, not orchestrator failure-handling —
  see [`analysis-orchestration.md`](analysis-orchestration.md#per-function-failure-isolation)
  for how real failures are handled.
