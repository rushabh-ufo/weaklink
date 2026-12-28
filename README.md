# Weaklink

Identifies AWS Lambda functions at high operational risk because of their
dependencies on other AWS services, and explains why. For how it works
today, start with [`docs/architecture.md`](docs/architecture.md). The
original requirements and target design are in
[`docs/design/`](docs/design/).

## This repository contains two independent applications

```
React Frontend
      │
      │ HTTPS REST API
      ▼
Amazon API Gateway
      │
      ▼
Node.js AWS Lambda Backend
```

**`backend/`** and **`frontend/`** are fully independent projects. Each has its
own `package.json`, `tsconfig.json`, dependency tree, environment
configuration, TypeScript models, test configuration, and build commands.
There is **no shared code directory** and neither project imports from the
other — the only thing connecting them is an HTTP contract, documented in
[`docs/api-contract.md`](docs/api-contract.md), which each side implements
with its own independently-defined models.

| | Backend | Frontend |
|---|---|---|
| Language | Node.js 22 + TypeScript | TypeScript |
| Framework | AWS Lambda (via AWS SAM) | React + Vite |
| Talks to AWS | Yes (Lambda, CloudWatch, DynamoDB, IAM, S3, SQS, SNS, EventBridge, API Gateway, Step Functions, Bedrock) | No — only calls the backend's REST API |
| Build | `sam build` | `npm run build` → `frontend/dist/` |
| Deploy | `sam deploy` → API Gateway + Lambda + DynamoDB + IAM roles | Upload `frontend/dist/` to an S3 bucket (not automated yet, not in `backend/template.yaml`) |
| Tests | Jest | Vitest |

## What's implemented

This is no longer a skeleton — the full analysis pipeline, both APIs, and the
dashboard UI are built and tested end to end:

- **Discovery** — every Lambda function in an account/region, its full
  configuration, its inbound triggers (API Gateway, S3, SQS, SNS,
  EventBridge, Kinesis, DynamoDB Streams, Amazon MQ/MSK) and outbound
  dependencies (IAM policy scanning, env-var pattern matching, invoke
  destinations, optional off-by-default source-code analysis), each with a
  confidence level.
- **Metrics & health** — CloudWatch invocation/error/throttle/duration
  metrics per function, plus per-dependency-type health signals (SQS queue
  depth/age, DynamoDB throttling, API Gateway latency/errors, a dependency
  Lambda's own error rate, Step Functions failures).
- **Resilience detection** — DLQs, on-success/on-failure destinations,
  async retry config, reserved concurrency, SQS redrive policy, event source
  mapping retries, EventBridge target retries, Step Functions retry/catch.
- **Risk scoring** — a deterministic, fully-explainable 0–100 score across
  12 weighted factors, classified into LOW/MEDIUM/HIGH/CRITICAL, with the
  complete factor breakdown always returned — no black-box ML anywhere in
  the score itself. See [`docs/risk-scoring.md`](docs/risk-scoring.md).
- **AI recommendations** — an optional Amazon Bedrock narrative layer that
  falls back to a deterministic template when Bedrock isn't configured or
  fails — the tool is fully usable, and fully explainable, without it. See
  [`docs/ai-risk-analysis.md`](docs/ai-risk-analysis.md).
- **Orchestration** — `AnalysisOrchestratorService` runs the complete
  per-function pipeline across every configured region for an account, with
  per-function and per-region failure isolation, and persists everything
  (jobs, function results, risk summaries, the dependency graph) to
  DynamoDB. See [`docs/analysis-orchestration.md`](docs/analysis-orchestration.md).
- **REST API** — all 7 `/analysis*` endpoints, with filtering, validation,
  and consistent error responses. See [`docs/api-contract.md`](docs/api-contract.md).
- **Dashboard UI** — summary cards, a sortable/filterable function table, an
  interactive dependency graph (distinct node types per AWS service), and a
  Lambda Risk Detail page explaining exactly why a function scored the way
  it did.
- **Demo mode** — `options.demo: true` on `POST /analysis` runs the exact
  same risk engine and AI layer against a fixed, realistic 10-function
  synthetic dataset — no AWS account, credentials, or target Lambda
  functions required. See [`docs/demo-mode.md`](docs/demo-mode.md).
- **Observability** — structured JSON logs and CloudWatch EMF metrics for
  the analyzer's own operation (started/completed/failed, functions/
  dependencies analyzed, API errors, AI failures, duration). See
  [`docs/observability.md`](docs/observability.md).
- **IAM** — least-privilege throughout: a dedicated execution role for the
  analyzer's own Lambdas, and a separate, read-only role (never a `Put`,
  `Create`, `Update`, `Delete`, or `Invoke` action anywhere) for every AWS
  call that inspects the account being analyzed. See
  [`docs/infrastructure.md`](docs/infrastructure.md) and
  [`docs/target-account-role.md`](docs/target-account-role.md).
- **Authentication** — self-hosted and single-tenant: each owner deploys
  Weaklink into their own AWS account. Every route except `GET /health`
  requires auth, chosen at deploy time with `AuthMode`: `COGNITO` (default,
  dashboard sign-in for an admin-created user) or `AWS_IAM` (SigV4, for
  CLI/CI). See [`docs/authentication.md`](docs/authentication.md).

The one piece still not implemented is the separate deterministic
`RecommendationService` (superseded in practice by the AI layer's
template-based fallback) — see [`docs/architecture.md`](docs/architecture.md)'s
status table for the exact, current line between built and planned.

## Repository structure

```
weaklink/
├── backend/                      Node.js 22 + TypeScript + AWS SAM — see backend/README.md
├── frontend/                     React + TypeScript + Vite — see frontend/README.md
├── docs/
│   ├── architecture.md           condensed, repo-oriented architecture summary (start here)
│   ├── api-contract.md           the frontend/backend HTTP contract (source of truth)
│   ├── dependency-discovery.md   dependency resolution design reference
│   ├── risk-scoring.md           risk scoring algorithm reference
│   ├── ai-risk-analysis.md       AI (Bedrock) risk-analysis component reference
│   ├── analysis-orchestration.md analysis workflow orchestrator reference
│   ├── persistence.md            DynamoDB persistence / key design reference
│   ├── infrastructure.md         AWS SAM stack / IAM design reference
│   ├── authentication.md         AuthMode (Cognito / IAM) and dashboard sign-in
│   ├── target-account-role.md    read-only analyzer IAM role reference
│   ├── observability.md          structured logs & CloudWatch metrics reference
│   ├── demo-mode.md              demo mode (no AWS account needed) reference
│   ├── deployment.md             backend vs. frontend deployment steps
│   └── design/
│       ├── SPECIFICATION.md      original product requirements
│       └── DESIGN.md             target system design (differs from the build in places)
├── CONTRIBUTING.md / CODE_OF_CONDUCT.md / SECURITY.md / CHANGELOG.md
├── LICENSE / NOTICE              Apache-2.0
└── .gitignore
```

## Getting started

### Prerequisites

- Node.js 22.x
- [AWS SAM CLI](https://docs.aws.amazon.com/serverless-application-model/latest/developerguide/install-sam-cli.html)
- Docker (used by `sam build`/`sam local` to emulate the Lambda execution environment)
- An AWS account and credentials (`~/.aws/credentials`, environment
  variables, or an assumed role) — needed to deploy the stack and for
  DynamoDB persistence; **not** needed to run demo-mode analyses once the
  stack is deployed, since demo mode's discovery/metrics are synthetic (only
  the job record itself is still written to DynamoDB — see
  [`docs/demo-mode.md`](docs/demo-mode.md))

### 1. Deploy the backend once

The fastest way to get a fully working system — API Gateway, DynamoDB table,
IAM roles — is to deploy the stack to your own AWS account:

```bash
cd backend
npm install
npm run build          # sam build
npm run deploy:dev      # sam deploy --config-env dev (first run: use deploy:guided instead)
```

Note the `ApiUrl` output at the end of the deploy — that's your backend's
base URL.

### 2. Run the frontend against it

```bash
cd frontend
npm install
cp .env.example .env
# edit .env: VITE_API_BASE_URL=<the ApiUrl from step 1>
npm run dev             # http://localhost:5173
```

### 3. Try it — with or without a real AWS Lambda estate

Start a real analysis against the account/region you deployed into:

```bash
curl -X POST "<ApiUrl>/analysis" \
  -H "Content-Type: application/json" \
  -d '{"accountId": "<your-account-id>", "regions": ["us-east-1"]}'
```

Or start a demo analysis — no real Lambda functions needed:

```bash
curl -X POST "<ApiUrl>/analysis" \
  -H "Content-Type: application/json" \
  -d '{"options": {"demo": true}}'
```

Either way, poll `GET <ApiUrl>/analysis/<analysisId>` until `status` is
`COMPLETED`, then open the frontend and enter the `accountId` from the
response (or `123456789012`, the fixed demo account id, for a demo job) in
the dashboard's account bar.

### 4. Iterating on backend code locally (optional)

`sam local start-api` runs the real handler code in a local Docker
container — useful for fast iteration without redeploying — but it still
needs a real DynamoDB table to read/write against (the analysis pipeline's
persistence isn't mocked, even in demo mode). Point it at the table step 1
already created:

```bash
cd backend
npm run validate        # sam validate --lint
npm run build            # sam build (bundles each handler with esbuild)
sam local start-api --parameter-overrides Stage=dev  # http://127.0.0.1:3000
curl http://127.0.0.1:3000/health
```

See [`backend/README.md`](backend/README.md) for the full local-dev
reference (esbuild/SAM CLI PATH note, `sam local invoke`, project layout).

## Testing

```bash
# Backend
cd backend
npm test                # jest — unit tests
npm run typecheck         # tsc --noEmit

# Frontend
cd frontend
npm test                  # vitest run
```

See [`docs/deployment.md`](docs/deployment.md) for the full deployment
reference (environments, parameters, and why backend/frontend stay on
separate lifecycles).

## Contributing

Contributions are welcome. See [`CONTRIBUTING.md`](CONTRIBUTING.md) for setup,
the checks a pull request must pass, and the easiest places to start. Everyone
taking part is expected to follow the [Code of Conduct](CODE_OF_CONDUCT.md).
Changes are listed in [`CHANGELOG.md`](CHANGELOG.md).

## Security

Please report vulnerabilities privately, as described in
[`SECURITY.md`](SECURITY.md), and not in public issues.

## License

Licensed under the [Apache License, Version 2.0](LICENSE). See [`NOTICE`](NOTICE).
