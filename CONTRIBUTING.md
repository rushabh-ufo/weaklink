# Contributing to Weaklink

Thanks for your interest in improving Weaklink. This guide covers how to set
up the project, the checks a change must pass, and the easiest places to
start.

By taking part you agree to follow the [Code of Conduct](CODE_OF_CONDUCT.md).
**Report security problems privately**, as described in
[SECURITY.md](SECURITY.md), not in a public issue or pull request.

## Ways to contribute

- **Report a bug**: open an issue with what you did, what you expected, what
  happened, and your Node.js and AWS SAM CLI versions.
- **Suggest a feature**: open an issue describing the problem first, before
  any code, so the approach can be agreed on.
- **Send a pull request**: for anything bigger than a small fix, open or
  comment on an issue first, so no one's work is wasted.

## Project layout

The repository holds two **independent** applications that share no code:

| | `backend/` | `frontend/` |
|---|---|---|
| What | Node.js 22 + TypeScript Lambda handlers, AWS SAM template | React + TypeScript + Vite dashboard |
| Tests | Jest | Vitest + Testing Library |
| Talks to | AWS APIs, DynamoDB | Only the backend's REST API |

The only link between them is the HTTP contract in
[`docs/api-contract.md`](docs/api-contract.md). Each side defines its own
TypeScript models for it. **If you change the contract, update that document
and both sides' models in the same pull request.**

Start with [`docs/architecture.md`](docs/architecture.md) for an overview.
The other files in [`docs/`](docs/) go deeper on each part.

## Development setup

Prerequisites:

- Node.js 22 or later
- [AWS SAM CLI](https://docs.aws.amazon.com/serverless-application-model/latest/developerguide/install-sam-cli.html)
  (only to build, run locally or deploy the backend)
- Docker (only for `sam local`)

```bash
git clone https://github.com/rushabh-ufo/weaklink.git
cd weaklink

cd backend && npm install && cd ..
cd frontend && npm install && cd ..
```

### Running locally

```bash
# Terminal 1: the API on http://127.0.0.1:3000 (needs Docker)
cd backend
npm run build
npm run local:api

# Terminal 2: the dashboard on http://localhost:5173
cd frontend
cp .env.example .env      # leave VITE_AUTH_MODE=none for local work
npm run dev
```

`sam local` doesn't enforce API authorizers, so local work needs no sign-in.
Analyses still write to DynamoDB, so a full local run needs a deployed stack
(see [`docs/deployment.md`](docs/deployment.md)). Demo mode
(`docs/demo-mode.md`) needs no AWS account to analyze, but still needs that
table.

Use `npm run build` rather than a bare `sam build`. The npm script makes
sure SAM finds the project's own esbuild.

## Checks a pull request must pass

Run these in each app you changed:

```bash
# backend/
npm run typecheck
npm test
npm run validate          # if you changed template.yaml

# frontend/
npm test
npm run build             # includes the type-check
```

Expectations:

- **Tests for behavior changes.** New logic comes with unit tests, and a bug
  fix comes with a test that fails without the fix.
- **No real AWS identifiers.** Use `123456789012` for account IDs in
  fixtures, tests, sample events and docs. Never commit credentials, real
  account IDs, ARNs, API URLs or `.env` files.
- **The analyzer stays read-only.** The target-account role must never gain
  a `Put`, `Create`, `Update`, `Delete` or `Invoke` permission. If you add a
  read permission, add it to both `backend/template.yaml` and
  `backend/target-account-role.yaml`, and explain it in
  [`docs/target-account-role.md`](docs/target-account-role.md).
- **Risk scoring stays deterministic.** Scores come only from the rule-based
  engine (see [`docs/risk-scoring.md`](docs/risk-scoring.md)). The optional
  AI layer may reword, but never decides a score.
- **Docs follow code.** Update the matching file in `docs/` (and the API
  contract, if it changed) in the same pull request.

## Good first contributions

Discovery is split into small, pluggable classes, each behind a one-method
interface. Adding support for another AWS service is usually one new class,
one line to register it, and its tests:

| To add | Implement | Register it in | Examples |
|---|---|---|---|
| A new **trigger** source (something that invokes a function) | `TriggerResolver` in `backend/src/services/triggers/trigger-resolver.ts` | `DependencyDiscoveryService` (`backend/src/services/dependency-discovery.service.ts`) | `s3-trigger.resolver.ts`, `sns-trigger.resolver.ts` |
| A new **outbound dependency** evidence source | `OutboundDependencyResolver` in `backend/src/services/dependencies/outbound-dependency-resolver.ts` | `DependencyDiscoveryService` | `iam-policy-dependency.resolver.ts`, `env-var-pattern-dependency.resolver.ts` |
| A new **resilience control** check (DLQ, retries, …) | `ResilienceControlDetector` in `backend/src/services/resilience/resilience-control-detector.ts` | `ResilienceAnalyzerService` (`backend/src/services/resilience-analyzer.service.ts`) | `sqs-controls.detector.ts`, `step-functions-controls.detector.ts` |

A new class that calls a new AWS API also needs that read-only permission in
both IAM templates (see the read-only rule above).
[`docs/dependency-discovery.md`](docs/dependency-discovery.md) explains how
evidence from several sources is merged and how confidence is assigned.

Issues labelled `good first issue` are a good place to start.

## Pull request process

1. Fork the repository and create a branch from `main`, for example
   `feature/sqs-fifo-detector` or `fix/graph-node-overlap`.
2. Make your change, with tests and docs.
3. Run the checks above.
4. Open a pull request that says what changed and why, links the issue, and
   notes anything a reviewer should test by hand (especially UI changes:
   a screenshot helps).
5. A maintainer will review it. Please keep the branch up to date with
   `main` while it's open.

Commit messages: a short summary line in the imperative ("Add SQS FIFO
detector"), with more detail in the body when it's useful.

## License

Weaklink is licensed under the [Apache License 2.0](LICENSE). By submitting
a contribution, you agree it's licensed under the same terms, as described
in section 5 of the license.
