# Security Policy

## Reporting a vulnerability

**Please don't open a public issue for security problems.**

Report them privately through GitHub's
[private vulnerability reporting](https://github.com/rushabh-ufo/weaklink/security/advisories/new)
(**Security** tab → **Report a vulnerability**). Include:

- what the problem is and which component it affects (backend API, analysis
  worker, IAM templates, frontend)
- steps to reproduce, or a proof of concept
- the impact you expect, for example reading another deployment's data,
  bypassing auth, or getting write access to an analyzed account

This is a volunteer-maintained project. We aim to acknowledge a report
within 7 days and to agree on a fix and disclosure timeline with you after
that. We'll credit you in the advisory unless you'd rather we didn't.

## Supported versions

Weaklink has no versioned releases yet. Only the latest commit on `main`
gets security fixes. Redeploy from `main` to pick them up.

## How Weaklink is meant to be deployed

Weaklink is **self-hosted and single-tenant**. Each owner deploys their own
stack into their own AWS account, and that stack analyzes accounts the owner
controls. No hosted service or shared backend exists, and the project
maintainers never see your data.

Everything below assumes that model. Within one deployment, **every
authenticated user can see everything that deployment has analyzed**. To
keep two groups' data apart, deploy two stacks.

## Threat model

### What we protect against

| Threat | Control |
|---|---|
| A stranger finds the API URL | Every route except `GET /health` requires auth: a Cognito ID token (`AuthMode=COGNITO`) or a SigV4 signature (`AuthMode=AWS_IAM`). There's no unauthenticated mode. See [`docs/authentication.md`](docs/authentication.md) |
| Self-registration | The Cognito user pool is admin-create-only. Users exist only if the stack or an administrator creates them |
| Token theft from the browser | Sign-in uses the authorization-code flow with PKCE and a checked `state`. Only a 60-minute ID token is kept, in `sessionStorage`. No refresh token is stored |
| Open redirect after sign-in | The post-login destination must be a path inside the app. Other origins are rejected |
| The analyzer changing the analyzed account | The inspection role is read-only. It holds no `Put`, `Create`, `Update`, `Delete` or `Invoke` action. See [`docs/target-account-role.md`](docs/target-account-role.md) |
| A bug or leaked credential in discovery code touching the app's own data | Two separate IAM roles. The worker's execution role can reach DynamoDB but not the target account. The inspection role can read the target account but not DynamoDB |
| Confused deputy on cross-account access | The standalone target-account role (`backend/target-account-role.yaml`) requires an `sts:ExternalId` |
| Secrets in Lambda environment variables | Values whose keys look secret are redacted before anything is stored (`backend/src/utils/env-redaction.ts`). Environment variables are never sent to the AI layer |
| Malicious code in an analyzed function's deployment package | The optional source-code analyzer (off by default) only parses the zip and runs regex matching. It never executes, imports or `eval`s package contents. Download size, entry count, file size and time are all capped |

### What we don't protect against

- **Authorized users.** Anyone who can sign in, or who holds
  `execute-api:Invoke` on the API, can read every result and start scans.
- **The deploying account's administrators.** Anyone with admin rights in
  the account hosting the stack can read the DynamoDB table, change the
  stack or assume the inspection role.
- **Denial of wallet by authorized users.** There's no per-user rate limit
  or usage plan. Scans make AWS API calls billed to the deployer.
- **Edge attacks.** No WAF is provisioned. If your deployment is reachable
  from the internet, consider putting AWS WAF in front of API Gateway.

## Options that weaken these protections

| Option | Effect |
|---|---|
| `options.includeUnredactedEnvVars: true` on `POST /analysis` | Stores **raw** environment variable values, secrets included, in the results table, and returns them from `GET /analysis/{id}/functions/{arn}` to any authenticated user. Leave it off unless you need it, and delete those analyses afterwards |
| `enableSourceCodeAnalysis` | Downloads each function's deployment package into the worker's memory. Packages aren't persisted, but source-level findings (resource names, SDK calls) are |
| Adding users to the Cognito pool | Each user gets full read access to every analysis in the deployment |

## Data at rest and in transit

- Results live in one DynamoDB table in the deploying account. It uses
  DynamoDB's default encryption at rest (an AWS-owned key) and has
  point-in-time recovery turned on. To use your own KMS key, add an
  `SSESpecification` to `AnalysisTable` in `backend/template.yaml`.
- All AWS API calls and all browser ↔ API Gateway traffic use TLS.
- The optional Bedrock layer (not yet wired into the template) only ever
  gets already-computed, already-redacted risk factors. It never sees raw
  AWS API responses or environment variables. See
  [`docs/ai-risk-analysis.md`](docs/ai-risk-analysis.md).

## Hardening checklist for deployers

- [ ] Deploy with `AuthMode=COGNITO` (dashboard) or `AuthMode=AWS_IAM`
      (API only), and set `AllowedOrigin` to the exact origin the dashboard
      is served from.
- [ ] Turn on TOTP MFA for your Cognito user. The pool allows it.
- [ ] Keep `includeUnredactedEnvVars` off.
- [ ] Analyzing another account: deploy `backend/target-account-role.yaml`
      there with a random `ExternalId`.
- [ ] Consider AWS WAF and a customer-managed KMS key for the table.
- [ ] Redeploy from `main` regularly to pick up fixes.
