# Changelog

All notable changes to this project are documented in this file.

The format is based on [Keep a Changelog](https://keepachangelog.com/en/1.1.0/),
and this project adheres to [Semantic Versioning](https://semver.org/spec/v2.0.0.html).

## [Unreleased]

## [0.1.0] - 2026-12-29

First public release. Alpha: expect breaking changes before 1.0.

### Added

- **Lambda discovery** across one or more regions of an AWS account: full
  function configuration, with secret-looking environment variables
  redacted before anything is stored.
- **Dependency discovery**:
  - Inbound triggers: API Gateway, S3, SQS, SNS, EventBridge, Kinesis,
    DynamoDB Streams, Amazon MQ and MSK.
  - Outbound dependencies: from IAM policies, environment variables and
    invoke destinations, plus optional deployment-package scanning. Each
    dependency gets a confidence level.
- **Metrics and dependency health** from CloudWatch: invocations, errors,
  throttles and duration, plus health signals per dependency type (SQS
  backlog, DynamoDB throttling, API Gateway latency, Step Functions
  failures, dependent Lambda errors).
- **Resilience control detection**: DLQs, on-failure destinations, async
  retry configuration, reserved concurrency, SQS redrive, event source
  mapping retries, EventBridge target retries, Step Functions retry and
  catch.
- **Deterministic risk scoring**: a 0–100 score across 12 weighted factors,
  in LOW / MEDIUM / HIGH / CRITICAL tiers, always returned with the full
  factor breakdown.
- **AI risk analysis layer** with a deterministic template fallback. Amazon
  Bedrock support is implemented but not yet wired into the SAM template.
- **REST API** (`/analysis*`) for starting analyses and reading results,
  documented in `docs/api-contract.md`.
- **Dashboard**:
  - summary cards and a filterable, sortable function table
  - an interactive dependency graph
  - a per-function risk detail page
  - starting a new analysis, with live progress, from the UI
- **Demo mode**: runs the full pipeline on a built-in 10-function sample,
  with no AWS account to analyze.
- **Authentication**: chosen at deploy time with the `AuthMode` parameter.
  - `COGNITO` (default): dashboard sign-in for admin-created users, using
    the Cognito hosted pages with PKCE.
  - `AWS_IAM`: SigV4-signed calls for CLI and CI use.
  - There is no unauthenticated mode.
- **Least-privilege IAM**: a separate read-only role for every call that
  inspects the analyzed account, and a standalone template
  (`backend/target-account-role.yaml`) for that role.
- **Observability**: structured JSON logs and CloudWatch EMF metrics for the
  analyzer's own operation.

### Security

- A deployment rejects analyses for any account other than the one it can
  inspect, so results are never saved under the wrong account ID.

[Unreleased]: https://github.com/rushabh-ufo/weaklink/compare/v0.1.0...HEAD
[0.1.0]: https://github.com/rushabh-ufo/weaklink/releases/tag/v0.1.0
