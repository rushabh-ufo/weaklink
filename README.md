# Weaklink

**Find the weak links in your AWS Lambda functions.** Weaklink maps every
function's triggers and downstream dependencies, flags missing retries, DLQs
and timeouts, and gives each function an explainable 0–100 risk score, so
you know which ones will break first when something they depend on fails.

[![License](https://img.shields.io/badge/license-Apache--2.0-blue.svg)](LICENSE)
![Status: alpha](https://img.shields.io/badge/status-alpha-orange.svg)

> **Status: alpha (v0.1.0).** It works end to end and is well tested, but
> expect rough edges and breaking changes before 1.0. Each deployment can
> analyze only the AWS account it's deployed in. See
> [Limitations](#limitations).

<!-- TODO: add a dashboard screenshot here, e.g.
![Weaklink dashboard](docs/images/dashboard.png) -->

## What it finds

- **Which functions are fragile, and why:** every score comes with the
  factors behind it: error and throttle rates, fan-out, synchronous and
  tightly coupled dependencies, unhealthy dependencies, missing DLQs and
  retries, timeout headroom, and single points of failure. No black-box
  scoring.
- **Missing safety nets:** no DLQ or on-failure destination, no retry
  configuration on event sources, no reserved concurrency, no SQS redrive,
  no Step Functions retry or catch.
- **Dependencies that are already struggling:** SQS backlogs, DynamoDB
  throttling, API Gateway errors, failing downstream Lambdas.
- **The blast radius:** an interactive graph of what triggers each function
  and what it calls.

## How it works

```
 Browser ──► API Gateway ──► API Lambdas ──► DynamoDB (results)
 (dashboard)  (Cognito auth)       │
                                   ▼  async
                            Worker Lambda ──assumes──► read-only role ──► your Lambda,
                                                                         CloudWatch, IAM,
                                                                         SQS, SNS, ...
```

You deploy Weaklink into your own AWS account with AWS SAM. It's
single-tenant: no data leaves your account, and nothing calls home. The
worker inspects your account through a read-only IAM role that can't change
anything. More detail: [`docs/architecture.md`](docs/architecture.md).

## Quick start

About 15 minutes. You need Node.js 22+, the
[AWS SAM CLI](https://docs.aws.amazon.com/serverless-application-model/latest/developerguide/install-sam-cli.html),
and AWS credentials that can create IAM roles.

**1. Deploy the backend** into your account:

```bash
git clone https://github.com/rushabh-ufo/weaklink.git
cd weaklink/backend
npm install
npm run build
sam deploy --guided --capabilities CAPABILITY_NAMED_IAM
```

The guided deploy asks for each setting. Keep the defaults except:
- **`AdminEmail`**: your email. Cognito sends your temporary password there.
- **`AllowedOrigin`**: keep `http://localhost:5173` to run the dashboard
  locally.

When it finishes, note the outputs `ApiUrl`, `CognitoDomain` and
`CognitoClientId`.

**2. Run the dashboard:**

```bash
cd ../frontend
npm install
cp .env.example .env
```

Edit `.env`:

```
VITE_API_BASE_URL=<ApiUrl, without the trailing slash>
VITE_AUTH_MODE=cognito
VITE_COGNITO_DOMAIN=<CognitoDomain>
VITE_COGNITO_CLIENT_ID=<CognitoClientId>
```

```bash
npm run dev
```

**3. Sign in and analyze.** Open **http://localhost:5173** (use
`localhost`, not `127.0.0.1`). Sign in with your email and the temporary
password, and set a new password. Then click **New analysis**:
- tick **Demo mode** to see a sample of 10 functions straight away, or
- enter your account ID and regions to analyze your real functions.

The dashboard shows progress and loads the results when the analysis
finishes.

For other environments, parameters and the API-only `AWS_IAM` mode, see
[`docs/deployment.md`](docs/deployment.md) and
[`docs/authentication.md`](docs/authentication.md).

## Cost

Everything is pay-per-use, with nothing always-on: Lambda, API Gateway,
DynamoDB on-demand, and Cognito. An idle deployment costs close to nothing.
Each analysis adds Lambda run time and AWS API calls, mainly CloudWatch
`GetMetricData`, which is priced per metric requested. So cost grows with
the number of functions and regions you analyze. Check your bill after the
first few runs.

## Limitations

- **One account per deployment.** Requests naming any other account ID are
  rejected. Multi-account support is planned.
- **Frontend hosting isn't automated.** Run the dashboard locally, or host
  `frontend/dist/` yourself (for example S3 + CloudFront), and set
  `AllowedOrigin` to that URL.
- **Bedrock isn't wired in yet.** Recommendations come from the
  deterministic template, so the tool is fully usable without Bedrock.
- **No CSV/HTML export yet.** Results are available in the dashboard and as
  JSON through the API.

## Features in detail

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
  interactive dependency graph (distinct node types per AWS service), a
  Lambda Risk Detail page explaining exactly why a function scored the way
  it did, and a **New analysis** form with live progress.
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

## Development

The repository holds two independent applications, connected only by the
HTTP contract in [`docs/api-contract.md`](docs/api-contract.md). Each has
its own dependencies, models, tests and build:

| | Backend | Frontend |
|---|---|---|
| Language | Node.js 22 + TypeScript | TypeScript |
| Framework | AWS Lambda (via AWS SAM) | React + Vite |
| Talks to AWS | Yes (Lambda, CloudWatch, DynamoDB, IAM, S3, SQS, SNS, EventBridge, API Gateway, Step Functions) | No, only the backend's REST API |
| Build | `npm run build` (`sam build`) | `npm run build` → `frontend/dist/` |
| Tests | Jest | Vitest |

To iterate on backend code without redeploying, `sam local start-api` runs
the handlers in Docker on http://127.0.0.1:3000. It doesn't enforce API
auth, so run the frontend with `VITE_AUTH_MODE=none` against it. It still
reads and writes the DynamoDB table of a deployed stack, even in demo mode.

```bash
cd backend
npm run build
sam local start-api --parameter-overrides Stage=dev
curl http://127.0.0.1:3000/health
```

See [`CONTRIBUTING.md`](CONTRIBUTING.md) for the full setup and the checks a
pull request must pass, and [`backend/README.md`](backend/README.md) for more
on local backend work.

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
