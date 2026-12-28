# Frontend — Weaklink

Standalone React + TypeScript + Vite application. Fully independent of
`backend/` — its own `package.json`, `tsconfig.json`, models, and test
configuration. It talks to the backend exclusively over HTTP REST (see
[`../docs/api-contract.md`](../docs/api-contract.md)); it never imports backend code.

## Stack

- React 18 + TypeScript
- Vite (dev server + build)
- Vitest + Testing Library (unit tests)

## Prerequisites

- Node.js 22.x (matches the backend's runtime; not a hard requirement for Vite itself)

## Install

```bash
cd frontend
npm install
```

## Configuration

Copy `.env.example` to `.env` and set the backend API URL for your environment:

```bash
cp .env.example .env
```

```
VITE_API_BASE_URL=http://127.0.0.1:3000   # e.g. `sam local start-api`, or a deployed API Gateway stage URL
```

`VITE_API_BASE_URL` is supplied independently for local development, staging, and
production, and is never hard-coded.

Sign-in is configured separately (see [`../docs/authentication.md`](../docs/authentication.md)):

```
VITE_AUTH_MODE=none        # local, against `sam local start-api` (no authorizers enforced)
VITE_AUTH_MODE=cognito     # deployed backend with AuthMode=COGNITO; also set:
VITE_COGNITO_DOMAIN=...    #   stack output CognitoDomain
VITE_COGNITO_CLIENT_ID=... #   stack output CognitoClientId
```

With `cognito`, every page requires sign-in through the Cognito hosted pages, and the
app must be served from the backend's `AllowedOrigin`.

## Local development

```bash
npm run dev        # Vite dev server, http://localhost:5173
```

Run the backend locally in a separate terminal (`sam local start-api` from `backend/`) so
`VITE_API_BASE_URL` has something to talk to.

## Tests

```bash
npm test           # vitest run
npm run test:watch
```

## Build

```bash
npm run build      # tsc --noEmit && vite build
```

Produces static assets under `frontend/dist/`. These files are uploaded to an
Amazon S3 bucket independently of this repository's build step — **no frontend
deployment automation exists yet**, and the backend's `template.yaml` does not
provision a frontend bucket.

## Project layout

```
frontend/
├── src/
│   ├── components/   presentational/UI components
│   ├── pages/        route-level views
│   ├── services/     HTTP calls to the backend API
│   ├── hooks/        React hooks wrapping services/state
│   ├── models/        frontend-only TypeScript interfaces (not shared with backend)
│   ├── auth/          Cognito sign-in (PKCE), AuthGate route guard
│   ├── utils/         fetch wrapper, formatting helpers
│   └── config/        environment variable loading (API URL, auth mode)
├── public/
├── tests/
├── vite.config.ts
└── package.json
```

## Current status

- **Dashboard** (`/`): enter an AWS account ID (persisted to `localStorage`)
  to load that account's latest analysis. Shows five summary cards (total
  functions, Critical/High/Medium/Low risk counts) and a sortable,
  filterable table of every function in the analysis (function, runtime,
  dependency count, error rate, throttle rate, risk score, risk level) —
  filterable by risk level, runtime, and AWS service dependency, and by a
  function-name search. Clicking a function name (or its row) opens its
  detail page; a link opens the dependency graph for the same analysis.
- **Dependency graph** (`/analysis/:analysisId/graph`): the account-wide
  discovered-dependency graph, with a distinct node type per AWS service
  (Lambda, S3, DynamoDB, SQS, SNS, EventBridge, API Gateway, Step
  Functions), filterable by risk level. Clicking a Lambda node surfaces its
  risk score, error rate, dependency count, and recommendations inline.
- **Function detail** (`/analysis/:analysisId/functions/:functionArn`):
  configuration, risk score breakdown, missing resilience controls,
  dependencies, metrics, and AI risk analysis (summary, failure scenarios,
  recommendations) for one function.
- Routing is `react-router-dom`; all data fetching goes through
  `services/analysis.service.ts` against the endpoints in
  [`../docs/api-contract.md`](../docs/api-contract.md) — no mock data.

- **New analysis** (dashboard header button): starts an analysis for an
  account and one or more regions, with an optional function-name prefix,
  metrics lookback, and opt-in deployment-package scanning. **Demo mode**
  runs against the built-in 10-function sample instead (see
  [`../docs/demo-mode.md`](../docs/demo-mode.md)). The dashboard then shows
  the job's progress, polling `GET /analysis/{id}` every 3 seconds, and
  loads the results when it finishes. Reloading mid-run picks the progress
  back up.

The form deliberately doesn't offer `includeUnredactedEnvVars` (see
[`../SECURITY.md`](../SECURITY.md)) or `enableNarrative` (Bedrock isn't wired
into the stack yet).
