# Backend — Weaklink

Node.js 22 + TypeScript AWS Lambda backend, built and deployed with AWS SAM.
This application is fully independent of `frontend/` — it has its own
`package.json`, `tsconfig.json`, models, and test configuration, and does not
import any code from the frontend.

## Stack

- Node.js 22, TypeScript
- AWS Lambda (`nodejs22.x`, `arm64`)
- Amazon API Gateway (REST API)
- Amazon DynamoDB (single-table analysis persistence — see `../docs/persistence.md`)
- Amazon Bedrock (optional — AI-generated recommendations, with a deterministic
  fallback when unconfigured; see `../docs/ai-risk-analysis.md`)
- AWS SDK for JavaScript v3 (`@aws-sdk/client-*`, `@aws-sdk/lib-dynamodb`)
- AWS SAM CLI (build, local invoke/API, validate, deploy)
- Jest (unit tests)
- esbuild (used internally by `sam build` to bundle each TypeScript handler)

## Prerequisites

- Node.js 22.x
- [AWS SAM CLI](https://docs.aws.amazon.com/serverless-application-model/latest/developerguide/install-sam-cli.html)
- Docker (used by `sam build`/`sam local` to emulate the Lambda execution environment)
- AWS credentials available via the standard credential provider chain (`~/.aws/credentials`,
  environment variables, or an assumed role) — **no credentials are ever hard-coded**

> **Note on esbuild + SAM CLI:** `sam build` bundles each handler with esbuild
> (see the `Metadata.BuildMethod: esbuild` on each function in `template.yaml`).
> Some AWS SAM CLI versions (e.g. 1.115.0) only look for `esbuild` on `PATH`,
> not in the project's local `node_modules`. The `npm run build` / `local:api` /
> `local:invoke` / `deploy:guided` scripts already prepend `./node_modules/.bin`
> to `PATH` for you. If you invoke the bare `sam` CLI directly instead of an
> npm script, run `export PATH="$PWD/node_modules/.bin:$PATH"` first (once per
> shell session), or `npm install -g esbuild`. Upgrading AWS SAM CLI to a
> recent version (`sam --version`; 1.115.0 is known-affected) also resolves this.

## Install

```bash
cd backend
npm install
```

## Local development

```bash
npm run validate      # sam validate --lint
npm run build          # sam build (bundles each handler with esbuild)
npm run local:api      # sam local start-api — serves the REST API on http://127.0.0.1:3000
npm run local:invoke   # sam local invoke <FunctionLogicalId> --event events/sample-events/<file>.json
```

Example:

```bash
curl http://127.0.0.1:3000/health
# {"status":"ok"}

sam local invoke HealthFunction --event events/sample-events/health-get.json
sam local invoke StartAnalysisFunction --event events/sample-events/start-analysis-post.json
```

`sam local` runs the real handler code, but `AnalysisRepository` still needs
a real DynamoDB table to read/write against — persistence isn't mocked, even
for a demo-mode job (`options.demo: true` fakes discovery/metrics, not
storage; see `../docs/demo-mode.md`). The simplest way to get a table to
point at locally is to `deploy` once (see below) and reuse that stack's
table/region via your AWS credentials — there's no bundled DynamoDB Local
setup in this repo today.

Try a demo-mode analysis without any real Lambda functions in your account —
still requires a deployed table as above:

```bash
curl -X POST http://127.0.0.1:3000/analysis \
  -H "Content-Type: application/json" \
  -d '{"options": {"demo": true}}'
```

## Tests

```bash
npm test              # all unit tests
npm run test:unit
npm run test:watch
npm run typecheck      # tsc --noEmit
```

## Deploy

```bash
npm run deploy:guided    # first-time only: sam deploy --guided, persists answers to samconfig.toml
npm run deploy:dev        # sam deploy --config-env dev      (us-east-1)
npm run deploy:staging    # sam deploy --config-env staging  (us-west-2)
npm run deploy:prod       # sam deploy --config-env prod     (us-east-1)
```

Each named environment in `samconfig.toml` pins its own deploy region and
`Stage`/`AllowedOrigin` parameters — see
[`../docs/infrastructure.md`](../docs/infrastructure.md#parameters-environment-name-and-region)
for how to add another environment or change one's region. Deploying
requires `CAPABILITY_NAMED_IAM` (already set in `samconfig.toml`): the stack
creates two explicitly-named IAM roles — see
[`../docs/infrastructure.md`](../docs/infrastructure.md#iam-two-roles-not-one).

For genuine cross-account analysis (today the tool only analyzes the account
it's deployed into), deploy `target-account-role.yaml` into the account being
analyzed and point `TargetEnvironmentRoleArn` at its output — see
[`../docs/target-account-role.md`](../docs/target-account-role.md#deploying).

## Project layout

```
backend/
├── src/
│   ├── handlers/       one file per API operation (thin — validate, delegate, respond)
│   ├── services/       discovery, metrics, dependency health, resilience detection,
│   │                   risk scoring, AI analysis, and the analysis orchestrator
│   ├── demo/           demo mode's fixed synthetic dataset + fixture-backed
│   │                   implementations of the orchestrator's five collaborator
│   │                   interfaces (see ../docs/demo-mode.md)
│   ├── repositories/   DynamoDB data access
│   ├── models/         backend-only TypeScript interfaces (not shared with frontend)
│   ├── config/         environment variable loading
│   └── utils/          logger, error normalization, metrics, HTTP response helpers
├── tests/
│   ├── unit/
│   └── integration/
├── events/sample-events/   sample API Gateway proxy events for `sam local invoke`
├── template.yaml         AWS SAM template (API Gateway + Lambda + DynamoDB + IAM)
├── target-account-role.yaml   standalone read-only IAM role for the analyzed account
├── samconfig.toml        AWS SAM CLI configuration
└── package.json
```

## Current status

`LambdaDiscoveryService` (`src/services/lambda-discovery.service.ts`) is
implemented: it discovers all Lambda functions in the configured region
(`ListFunctions`, paginated) and fetches full configuration for each
(`GetFunction`) — runtime, memory, timeout, last-modified, architectures,
execution role, environment variables (redacted by default — see
`src/utils/env-redaction.ts`), VPC config, layers, reserved concurrency,
dead-letter config, EFS file system configs, and package type. It uses only
the standard AWS credential provider chain (the Lambda execution role once
deployed, or your local profile/credentials under `sam local`) — no
credentials are hard-coded. It is not yet called from any handler.

`DependencyDiscoveryService` (`src/services/dependency-discovery.service.ts`)
is implemented for **both directions**:

- **Inbound triggers** — "what invokes this function" — via a modular
  resolver registry under `src/services/triggers/`: event source mappings
  (SQS, Kinesis, DynamoDB Streams, Amazon MQ, MSK) and resource-policy-derived
  triggers (S3 bucket notifications, SNS subscriptions, EventBridge rule
  targets, API Gateway integrations).
- **Outbound dependencies** — "what this function calls" — via a modular
  resolver registry under `src/services/dependencies/`: execution-role IAM
  policy scanning, environment variable pattern matching, the function's own
  configured DLQ/invoke-destination behavior, and an **optional, off-by-default**
  source-code analyzer (downloads the deployment package where permissions
  allow and statically scans it for AWS SDK call sites — never executes
  anything from it; bounded by configurable package-size and analysis-time
  limits). An IAM permission alone is never treated as proof of usage — it
  caps confidence at LOW; corroboration from a second, independent signal (or
  an explicit invoke destination) raises it to MEDIUM/HIGH.

See [`../docs/dependency-discovery.md`](../docs/dependency-discovery.md) for
the full architecture, the confidence model, and how to add a new source type.

`CloudWatchService` (`src/services/cloudwatch.service.ts`) is implemented: for
any set of functions, it fetches Invocations, Errors, Throttles, Duration
(average + p95 "where available"), and ConcurrentExecutions over a
configurable time window (default: the last 24 hours), computing
`errorRatePercent`/`throttleRatePercent` from the raw sums. A function with
zero invocations in the window is reported distinctly (`hasInvocations:
false`, rates `null`, not a misleading `0`) rather than looking artificially
healthy. Every function's six metric queries are packed into a single
`GetMetricData` call alongside as many other functions as fit under its
500-query limit (~83 functions/call) with a `Period` spanning the whole
window, so CloudWatch does the aggregation server-side — no per-function,
per-metric API calls. A batch that fails (e.g. throttling) is marked
`status: 'UNAVAILABLE'` rather than silently reported as zero-traffic.

`DependencyHealthService` (`src/services/dependency-health.service.ts`)
extends this to the *dependencies themselves* — where meaningful: SQS
(`ApproximateNumberOfMessagesVisible`, `ApproximateAgeOfOldestMessage`),
DynamoDB (`ThrottledRequests`, `SystemErrors`), API Gateway (`4XXError`,
`5XXError`, `Latency`), a dependency Lambda function (`Errors`, `Throttles`),
and Step Functions (`ExecutionsFailed`, `ExecutionsTimedOut`) — each from that
resource's own CloudWatch namespace, batched per AWS region. A dependency
whose ARN can't be resolved to concrete dimensions (e.g. a wildcarded
synthetic ARN) or whose batch call fails never aborts the scan — every
affected metric is marked `status: 'UNAVAILABLE'` with a `reason` instead. See
[`../docs/dependency-discovery.md`](../docs/dependency-discovery.md) for the
full metric table and how to add another target type.

`RiskEngineService` (`src/services/risk-engine.service.ts`) computes the
deterministic 0–100 Dependency Risk Score: 12 independently-weighted factors
(error rate, throttling, dependency count, synchronous dependency ratio,
dependency health, missing DLQ, missing retry config, timeout hygiene,
duration/timeout ratio, direct service coupling, high fan-out, single point
of failure), each capped and summing to at most 100, classified into
LOW/MEDIUM/HIGH/CRITICAL tiers. `ResilienceAnalyzerService`
(`src/services/resilience-analyzer.service.ts`) detects the resilience
controls that feed into it, via a modular registry under
`src/services/resilience/`: Lambda DLQ, Lambda destinations (on-success/on-
failure), asynchronous invocation retry configuration, reserved concurrency,
SQS redrive policy, event source mapping retry configuration, EventBridge
target retry policy, and Step Functions retry/catch (searched recursively in
the state machine's own definition) — producing `implementedControls` and
`missingControls`, with a control that isn't applicable (e.g. DLQ for a
purely synchronous function) or couldn't be checked (a failed AWS call)
appearing in neither list rather than being guessed at. No AI/LLM is
involved anywhere in the computation — every
point in the score traces to one factor's formula, always returned in full
(`factorBreakdown`) even for factors that contribute 0. See
[`../docs/risk-scoring.md`](../docs/risk-scoring.md) for the complete
algorithm, every weight's rationale, and worked LOW/MEDIUM/HIGH/CRITICAL
examples.

`AiRiskAnalysisService` (`src/services/ai-risk-analysis.service.ts`) adds a
narrative layer on top of the deterministic score: when `enableNarrative` is
requested and a Bedrock model is configured, it asks the model for
plain-language findings/recommendations grounded in that function's own
factor breakdown; otherwise (or on any Bedrock failure) it falls back to a
deterministic, template-based analysis derived directly from the risk
factors — so recommendations are always produced, and the tool never
depends on Bedrock to be fully functional. See
[`../docs/ai-risk-analysis.md`](../docs/ai-risk-analysis.md).

`AnalysisOrchestratorService` (`src/services/analysis-orchestrator.service.ts`)
composes all of the above into the complete workflow: for every region in a
job, discover functions → resolve dependencies → collect metrics/health →
detect resilience → score risk → generate recommendations → persist each
function's result immediately, then build and persist the account-wide
dependency graph and finalize the job (`COMPLETED`/`PARTIAL`/`FAILED`), with
per-function and per-region failure isolation throughout. `POST /analysis`
persists a `PENDING` job and asynchronously invokes a second Lambda
(`run-analysis-worker`, 15-minute timeout, not exposed via API Gateway) to
actually run it — a stand-in for the target Step Functions Distributed Map
orchestration. See [`../docs/analysis-orchestration.md`](../docs/analysis-orchestration.md).

All seven `/analysis*` handlers are fully wired to `AnalysisRepository`
(DynamoDB — see [`../docs/persistence.md`](../docs/persistence.md)) and
support the filtering/pagination described in
[`../docs/api-contract.md`](../docs/api-contract.md): `POST /analysis`,
`GET /analysis`, `GET /analysis/{analysisId}`,
`GET /analysis/{analysisId}/functions` (filterable by risk level, AWS
service dependency, runtime), `GET /analysis/{analysisId}/functions/{functionName}`,
`GET /analysis/{analysisId}/graph`, and `GET /analysis/{analysisId}/risks`.
`GET /health` remains fully functional.

**Demo mode** (`options.demo: true` on `POST /analysis`) runs this entire
pipeline — including the real, unmodified `RiskEngineService` and
`AiRiskAnalysisService` — against a fixed, hand-authored 10-function
synthetic dataset (`src/demo/demo-fixtures.ts`) covering every requested
dependency pattern and all four risk tiers, with no AWS credentials or
target Lambda functions required. See [`../docs/demo-mode.md`](../docs/demo-mode.md).

The analyzer also emits structured JSON logs and CloudWatch EMF metrics
about its own operation (analysis started/completed/failed, functions and
dependencies analyzed, AWS API errors, AI analysis failures, duration) — see
[`../docs/observability.md`](../docs/observability.md).

The one piece of `DESIGN.md`'s pipeline still not implemented is the
separate deterministic `RecommendationService` — superseded in practice by
`AiRiskAnalysisService`'s own template-based fallback, which already covers
the same ground. See [`../docs/architecture.md`](../docs/architecture.md)'s
status table for the exact, current line between built and planned.
