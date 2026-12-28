# Infrastructure — AWS SAM stack

Full design: [`design/DESIGN.md`](design/DESIGN.md) §10 ("IAM permissions"). Related
references: [`architecture.md`](architecture.md) (how this fits the two
applications), [`persistence.md`](persistence.md) (the DynamoDB table this
stack provisions), [`analysis-orchestration.md`](analysis-orchestration.md)
(what runs inside `RunAnalysisWorkerFunction`).

**Status:** implemented — `backend/template.yaml` (AWS SAM). Everything
below is provisioned by that one template; nothing in this stack is created
by hand or by a separate script.

## What's provisioned

| Resource | Purpose |
|---|---|
| `AnalyzerApi` (API Gateway REST API) | The `/health`, `/analysis*` HTTP surface — see [`api-contract.md`](api-contract.md) |
| 9 Lambda functions | One per API operation, plus `RunAnalysisWorkerFunction` (not exposed via API Gateway — see below) |
| `AnalysisTable` (DynamoDB) | Analysis executions, function results, dependency graphs — see [`persistence.md`](persistence.md) |
| `RunAnalysisWorkerExecutionRole`, `TargetEnvironmentInspectionRole` (IAM roles) | See "IAM: two roles, not one" below |
| One `AWS::Logs::LogGroup` per function | Explicit (not implicit) so retention is controlled — `LogRetentionInDays` parameter, default 14 days |

The frontend (React SPA) is **not** provisioned here — it has its own
independent build/deploy lifecycle (see [`architecture.md`](architecture.md)).
Also not part of this template: `backend/target-account-role.yaml`, a
separate, standalone CloudFormation template for the read-only role deployed
into the account being *analyzed* — see [`target-account-role.md`](target-account-role.md).

## IAM: two roles, not one

Every other Lambda in this stack only ever touches `AnalysisTable` — for
those, SAM's own `Policies:` convenience (`DynamoDBReadPolicy`/
`DynamoDBCrudPolicy`, scoped to that one table, plus `LambdaInvokePolicy`
scoped to one function ARN for `StartAnalysisFunction`) is already tight and
appropriate, and each function gets its own SAM-managed execution role.

`RunAnalysisWorkerFunction` is different: it's the one function that calls
into the AWS account being *analyzed* — `LambdaDiscoveryService`,
`DependencyDiscoveryService`, `CloudWatchService`, `DependencyHealthService`,
`ResilienceAnalyzerService`, and the `triggers/`/`dependencies/` resolver
registries all make read-only AWS API calls (`lambda:List*`, `iam:Get*`,
`cloudwatch:GetMetricData`, `sqs:GetQueueAttributes`, etc.) against whatever
Lambda functions, IAM roles, queues, topics, and state machines the scan
scope covers — resources this application doesn't own and can't know the
ARNs of ahead of time. Granting that same broad, necessarily-wildcarded
read-only policy directly on the function's own execution role — the
approach this template used before this split — would mean the *same*
credentials that read/write `AnalysisTable` could also enumerate IAM
policies and CloudWatch metrics across the whole account. A bug or a leaked
credential in either code path would have blast radius across both.

So `RunAnalysisWorkerFunction`'s permissions are split across two IAM roles:

```
RunAnalysisWorkerExecutionRole            TargetEnvironmentInspectionRole
(the function's actual execution role)    (assumed via sts:AssumeRole)
─────────────────────────────────────     ─────────────────────────────────
DynamoDB CRUD on AnalysisTable             Lambda, CloudWatch, IAM role
CloudWatch Logs (its own log group only)   policies, S3 notification config,
X-Ray trace segments                       DynamoDB, SQS, SNS, EventBridge,
sts:AssumeRole -> InspectionRole only      API Gateway, Step Functions,
                                            Kinesis — every action read-only
                                            and individually justified
```

`TargetEnvironmentInspectionRole`'s full action-by-action policy — every
permission, its exact resource scope, and why it's there — is documented
separately in [`target-account-role.md`](target-account-role.md), alongside
`backend/target-account-role.yaml`: a standalone, non-SAM CloudFormation
template that provisions the *same* action set as its own role, deployable
independently (in a genuinely separate target account, once that's wired
up — see below). The two are kept in lock-step by hand; that doc is the
canonical source for "why does this role have permission X". In short:
`TargetEnvironmentInspectionRole` holds **only** that read-only action
list — no DynamoDB *item* access (table/stream metadata only), no `logs:*`,
no way to invoke, write, or delete anything, in this account or any other.
The application code enforces the same split:
`backend/src/utils/target-environment-credentials.ts` provides the assumed-
role credentials, and every AWS SDK client that inspects the target account
is constructed with them (`new LambdaClient({ credentials:
targetEnvironmentCredentials() })`, and so on across every discovery/metrics/
resilience-detection client) — DynamoDB (`analysis.repository.ts`), the
self-invoke of `RunAnalysisWorkerFunction`
(`handlers/start-analysis.ts`), and Bedrock (`bedrock-narrative.client.ts`)
deliberately keep using the function's own default execution-role
credentials, since none of those are "inspecting the target environment".

`TARGET_ENVIRONMENT_ROLE_ARN` (env var, set to
`TargetEnvironmentInspectionRole`'s ARN) is how the code finds the role to
assume. When it's unset — a unit test, or `sam local` running without this
template deployed — `targetEnvironmentCredentials()` returns `undefined` and
every AWS SDK client falls back to the default credential provider chain,
the same "explainable without extra config" fallback pattern
`ApplicationConfig.bedrockModelId` already uses.

### Why two roles in the *same* account today, and what changes later

[`design/DESIGN.md`](design/DESIGN.md) §10's target architecture assumes the account
being analyzed is a genuinely separate, customer-owned account, reached via
`sts:AssumeRole` with an `ExternalId` condition into a role *that account*
deploys (§10.1) — full cross-account support (§13). That's explicitly not
built yet (see [`architecture.md`](architecture.md)'s status table): today
the tool only analyzes the account it's deployed into.

This two-role split is the same shape, one step early: `TargetEnvironmentInspectionRole` already
models "the permissions a target account's read-only role would grant" —
it's just deployed in this stack rather than by a customer, so its trust
policy names `RunAnalysisWorkerExecutionRole` directly instead of an
`ExternalId`-gated cross-account principal. Turning this into real
cross-account access later means pointing `TargetEnvironmentRoleArn` at a
role deployed in a different account (plus adding the `ExternalId`
condition for confused-deputy protection) — no application code changes,
since `targetEnvironmentCredentials()` already only cares about the ARN.

### Avoiding a circular IAM dependency

`RunAnalysisWorkerExecutionRole`'s policy needs
`TargetEnvironmentInspectionRole`'s ARN (to scope its `sts:AssumeRole`
permission to exactly that one role); `TargetEnvironmentInspectionRole`'s
trust policy needs to name `RunAnalysisWorkerExecutionRole` as the only
principal allowed to assume it. Referencing each other via `!GetAtt` in both
directions would be a circular resource dependency, which CloudFormation
rejects outright. The fix: `RunAnalysisWorkerExecutionRole` is given an
explicit, predictable `RoleName`
(`weaklink-worker-exec-${Stage}`), and
`TargetEnvironmentInspectionRole`'s trust policy references it as a plain
`!Sub` ARN string built from that name, not `!GetAtt`.

That ARN goes in an `aws:PrincipalArn` condition, not in `Principal`. The
`Principal` is the account (`arn:aws:iam::<account>:root`). IAM rejects a
trust policy that names a role in `Principal` before that role exists. With
no dependency between the two roles, CloudFormation may create the
inspection role first, and the first deploy then fails with "Invalid
principal in policy". The account principal always exists, so creation
order doesn't matter. Only the worker role matches the condition, and the
worker's own policy still allows `sts:AssumeRole` on this one role only.

Explicit `RoleName`s mean deploying this template requires
`CAPABILITY_NAMED_IAM` (not just `CAPABILITY_IAM`) — already set in
`samconfig.toml`.

### Why `RunAnalysisWorkerFunction` needs its own explicit IAM policies for logs and tracing

Every other function in this template lets SAM auto-generate its execution
role from `Policies:`, which also transparently attaches CloudWatch Logs
write access and (because `Globals.Function.Tracing: Active`) X-Ray write
access. Providing a custom `Role:` (required to point at
`RunAnalysisWorkerExecutionRole` instead) opts out of that convenience
entirely — so its own log-group and X-Ray permissions are written out by
hand in `RunAnalysisWorkerExecutionRole`'s policy, scoped to exactly its own
log group rather than the wildcarded `arn:aws:logs:*:*:*` AWS's own
`AWSLambdaBasicExecutionRole` managed policy would grant.

## Parameters: environment name and region

`Stage` (`dev`/`staging`/`prod`, default `dev`) is the environment-name
parameter — it's threaded through every resource name (`AnalysisTable`,
every Lambda `FunctionName`, both IAM role names, the API Gateway stage) so
the three environments never collide, and can coexist in the same AWS
account if needed.

Deployment **region** is a different kind of parameter: a CloudFormation
stack doesn't choose its own deploy region from inside the template (there's
no `Parameters:` entry that could do this — `AWS::Region` is a read-only
pseudo-parameter reflecting wherever the stack *was* deployed, output as
`DeployedRegion`). Region is chosen by whoever invokes `sam deploy`. This
template parameterizes it the idiomatic SAM way: `samconfig.toml` defines
one **named config environment** per `Stage`, each pinning its own region:

| Config environment | `Stage` | Region | Deploy |
|---|---|---|---|
| `dev` (and `default`, for a bare `sam deploy`) | `dev` | `us-east-1` | `npm run deploy:dev` |
| `staging` | `staging` | `us-west-2` | `npm run deploy:staging` |
| `prod` | `prod` | `us-east-1` | `npm run deploy:prod` |

(`staging`'s region and every environment's `AllowedOrigin` are illustrative
placeholders — set them to match where you actually deploy the frontend and
run the API.) Each maps to `sam deploy --config-env <name>`, which SAM reads
from the matching `[<name>.deploy.parameters]` block — `region` there sets
`--region`, and `parameter_overrides` sets `Stage` (and `AllowedOrigin`) to
match, so the two never drift apart. Adding a fourth environment, or moving
one to a different region, is a `samconfig.toml` edit — never a
`template.yaml` change.

## Deploying

```bash
cd backend
npm install
npm run build           # sam build
npm run deploy:dev       # sam deploy --config-env dev
npm run deploy:staging   # sam deploy --config-env staging
npm run deploy:prod      # sam deploy --config-env prod
```

`npm run deploy:guided` (`sam deploy --guided`) remains available for a
first-time interactive deploy that writes its own answers back into
`samconfig.toml`'s `[default]` block.

## What's deliberately not here

- **Frontend hosting** (S3 bucket, CloudFront) — independent lifecycle, see
  [`architecture.md`](architecture.md).
- **Cross-account `sts:AssumeRole`** — see "why two roles in the same
  account today" above; `TargetEnvironmentRoleArn` already supports pointing
  at a role in a different account, and `backend/target-account-role.yaml`
  (see [`target-account-role.md`](target-account-role.md)) is already the
  standalone template such a role would be deployed from — what's missing
  is only the operational wiring (per-account `ExternalId` storage/rotation,
  a StackSet for onboarding many accounts at once, per design/DESIGN.md §10.1/§13).
- **Step Functions orchestration** — `RunAnalysisWorkerFunction`'s
  in-process concurrency bound is a stand-in (see
  [`analysis-orchestration.md`](analysis-orchestration.md)); replacing it
  doesn't change this stack's IAM shape, just how `runAnalysis` gets
  invoked.
- **`bedrock:InvokeModel` IAM policy / `BEDROCK_MODEL_ID`** — not yet wired
  into this template (see [`ai-risk-analysis.md`](ai-risk-analysis.md));
  `AiRiskAnalysisService` already runs fully explainable without it.
