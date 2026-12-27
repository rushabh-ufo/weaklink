# Deployment — reference

The backend and frontend have separate, independent build and deployment
lifecycles. There is no shared deployment pipeline in this repository yet —
each is described below as it stands today. Full detail on what the backend
stack provisions and its IAM design: [`infrastructure.md`](infrastructure.md);
the separate read-only role deployed into an analyzed account:
[`target-account-role.md`](target-account-role.md).

## Backend

```
sam build
    ↓
sam deploy --config-env <dev|staging|prod>
    ↓
API Gateway + Lambda + DynamoDB + IAM roles
```

```bash
cd backend
npm install
npm run build            # sam build
npm run deploy:dev       # sam deploy --config-env dev
npm run deploy:staging   # sam deploy --config-env staging
npm run deploy:prod      # sam deploy --config-env prod
```

`npm run deploy:guided` (`sam deploy --guided`) is available for a first-time
interactive deploy that writes its own answers back into `samconfig.toml`'s
`[default]` block.

Key SAM parameters (`backend/template.yaml`):

- `Stage` — deployment stage name (`dev` / `staging` / `prod`), default `dev`
  — see [`infrastructure.md`](infrastructure.md#parameters-environment-name-and-region)
  for how this and the deploy **region** are parameterized per environment
  via `samconfig.toml`'s named config environments.
- `AllowedOrigin` — CORS allowed origin for the frontend, e.g. the S3/CloudFront
  URL of the deployed frontend. Configurable per environment; never hard-coded.
- `LogRetentionInDays` — CloudWatch Logs retention for all function log groups.

The stack's `ApiUrl` output is the value the frontend's `VITE_API_BASE_URL`
should point at for that environment.

Deploying requires `CAPABILITY_NAMED_IAM` (already set in `samconfig.toml`):
the stack creates two explicitly-named IAM roles for `RunAnalysisWorkerFunction`
— its own execution role, and a separate role assumed only for AWS calls
that inspect the account being analyzed — see
[`infrastructure.md`](infrastructure.md#iam-two-roles-not-one).

## Frontend

```
npm run build
    ↓
frontend/dist
    ↓
S3 deployment
```

```bash
cd frontend
npm install
cp .env.example .env   # set VITE_API_BASE_URL to the target environment's ApiUrl
npm run build
```

Produces static assets under `frontend/dist/`. **Uploading `frontend/dist/` to
an S3 bucket (and any CloudFront invalidation) is not yet automated** — this is
a deliberate scope boundary for the current phase (see root `README.md`) and
the backend's `template.yaml` intentionally does not provision a frontend
bucket. That automation is added in a later phase, as its own independent step
that does not modify `backend/template.yaml`.

## Why separate lifecycles

The backend and frontend are versioned, tested, and deployed independently so
that:

- a frontend-only change (copy, layout, a new page) never requires a backend
  build/deploy, and vice versa;
- the frontend can point at any backend environment (`dev`, `staging`, `prod`,
  or a teammate's local `sam local start-api`) purely by changing
  `VITE_API_BASE_URL`, with no code change;
- the backend's CORS configuration (`AllowedOrigin`) is the only coupling
  point, and it is a deploy-time parameter, not a build-time dependency.
