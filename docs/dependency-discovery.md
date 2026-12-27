# Dependency Discovery — reference

Full design: [`../DESIGN.md`](../DESIGN.md) §4 ("Dependency discovery flow") and
[`../SPECIFICATION.md`](../SPECIFICATION.md) FR-DEP-1..8.

## Summary

Each function's dependencies are resolved in both directions, via six
independent, pluggable methods, then merged/de-duplicated by
(direction, target type, target ARN, relationship type):

| Method | Direction | Base confidence | Status |
|---|---|---|---|
| Event source mappings (`ListEventSourceMappings`) — SQS, Kinesis, DynamoDB Streams, Amazon MQ, MSK | INBOUND | HIGH | **Implemented** |
| Resource policy (`GetPolicy`) — S3, SNS, EventBridge, API Gateway | INBOUND | HIGH | **Implemented** |
| Explicit invoke/failure destinations (DLQ, `GetFunctionEventInvokeConfig`) | OUTBOUND | HIGH | **Implemented** |
| Environment variable pattern matching | OUTBOUND | MEDIUM | **Implemented** |
| Static source-code AWS SDK call detection — **optional, off by default** | OUTBOUND | MEDIUM | **Implemented** |
| IAM execution-role policy scan (inline + managed) | OUTBOUND | LOW | **Implemented** |

`DependencyDiscoveryService.resolveDependencies(functionConfig, options)` is
the single, unified entry point for both directions; `options.enableSourceCodeAnalysis`
is the only thing that changes what runs (see below).

## Inbound trigger discovery — "what invokes this function"

Fetches the function's resource-based policy once (`lambda:GetPolicy`), then
runs a registry of independent `TriggerResolver`s in parallel:

```
backend/src/services/triggers/
├── trigger-resolver.ts                        shared interface + context types
├── resource-policy-parser.ts                   parses GetPolicy's raw JSON into typed grants
├── event-source-mapping-trigger.resolver.ts    SQS, Kinesis, DynamoDB Streams, Amazon MQ, MSK
├── s3-trigger.resolver.ts                       S3 bucket notifications
├── sns-trigger.resolver.ts                       SNS topic subscriptions
├── eventbridge-trigger.resolver.ts               EventBridge rule targets
└── api-gateway-trigger.resolver.ts               API Gateway integrations
```

Two different discovery mechanisms are represented, because AWS itself models
them differently:

- **Event source mappings** — SQS, Kinesis, DynamoDB Streams, Amazon MQ, and
  MSK all use the same Lambda API concept (`ListEventSourceMappings`); the
  resolver tells them apart by pattern-matching the `EventSourceArn`'s service
  segment (`:sqs:`, `:kinesis:`, `:dynamodb:`, `:mq:`, `:kafka:`).
- **Resource-based policy grants** — S3, SNS, EventBridge, and API Gateway
  invoke Lambda directly (push model); the specific source resource ARN is
  read from the `AWS:SourceArn` condition on the `lambda:InvokeFunction`
  statement AWS attaches automatically when each trigger is configured. This
  avoids having to enumerate every bucket/topic/rule/API in the account.

Each resource-policy-based resolver then enriches its `metadata` "where
practical" with one additional, best-effort API call (S3 notification config,
SNS subscription ARN, EventBridge schedule/pattern/retry policy, API Gateway
name). A failed enrichment call never drops the relationship — it's already
confirmed by the resource policy — it just leaves `metadata.enriched: false`.

Step Functions is **not** in this list yet — a state machine invoking a
Lambda task isn't exposed via a resource-based policy statement the same way;
it needs its own resolver reading the state machine definition (a natural
future addition to this registry).

Inbound records are always **HIGH** confidence — both discovery methods are
direct AWS API confirmations, not heuristics.

## Outbound dependency discovery — "what this function calls"

Analyzes the function's **execution role IAM policies** and **environment
variables** to infer what it might call, plus reads its own **explicitly
configured invoke/failure destinations** — spec FR-DEP-3, FR-DEP-4:

```
backend/src/services/dependencies/
├── outbound-dependency-resolver.ts              shared interface + context type
├── arn-resource-classifier.ts                    classifies/normalizes an ARN (or a few unambiguous URL forms) into a target type
├── iam-policy-parser.ts                          decodes + parses an IAM policy document into Allow statements
├── iam-policy-dependency.resolver.ts             scans inline + attached managed policies on the execution role
├── env-var-pattern-dependency.resolver.ts        pattern-matches environment variable values
├── event-invoke-config-dependency.resolver.ts    reads DLQ + GetFunctionEventInvokeConfig destinations
├── package-downloader.ts                          streams a URL into memory, enforcing a size cap
├── source-code-pattern-detector.ts                pure text-pattern AWS SDK call detector (JS/TS/Python)
└── source-code-dependency.resolver.ts             optional: downloads + scans the deployment package (see below)
```

Detects: DynamoDB tables, S3 buckets, SQS queues, SNS topics, other Lambda
functions, Step Functions state machines, EventBridge (event buses/rules),
Kinesis streams, Secrets Manager secrets, and SSM parameters.

**A key rule this module follows literally: an IAM permission is never
treated as proof a resource is actually used.** A role can be over-permissioned,
copy-pasted from another function, or grant access "just in case" — none of
that means the function calls it at runtime. So:

- `IamPolicyDependencyResolver` → every dependency it finds starts at **LOW**
  confidence, always, regardless of how specific the granted ARN is.
- `EnvVarPatternDependencyResolver` → a specific resource reference (ARN, or
  an SQS queue URL / S3 virtual-hosted/path-style URL) actually present in
  configuration is stronger evidence than a permission, but still not proof
  the variable is ever read — starts at **MEDIUM**. Bare resource-name
  guessing (a plain string with no ARN/URL wrapper) is deliberately not
  attempted — too imprecise to assert anything from.
- `EventInvokeConfigDependencyResolver` → the function's own dead-letter
  queue and on-success/on-failure destinations are explicit, developer-
  configured behavior — the strongest non-runtime-trace evidence available —
  **HIGH** confidence.
- `SourceCodeDependencyResolver` (optional, see below) → an actual AWS SDK
  call site found in the function's own code is stronger than a bare
  permission, but still static analysis, not a runtime trace — starts at
  **MEDIUM**, the same tier as an environment variable match.

`DependencyDiscoveryService` then **recomputes** each outbound record's final
confidence from its *combined* evidence after merging:

| Evidence combination | Final confidence |
|---|---|
| Explicit invoke/failure destination (any) | HIGH |
| IAM permission **and** (environment variable **or** source code) point at the same resource | HIGH |
| Environment variable **and** source code both point at the same resource | HIGH |
| Environment variable only, or source code only | MEDIUM |
| IAM permission only | LOW |

Every relationship is a `DependencyRecord` (see
`backend/src/models/dependency.model.ts`):

```ts
{
  targetType: 'DYNAMODB' | 'S3' | 'SQS' | 'SNS' | 'LAMBDA' | 'STEP_FUNCTIONS'
            | 'EVENTBRIDGE' | 'KINESIS' | 'SECRETS_MANAGER' | 'SSM_PARAMETER' | ...,
  targetId: string,                    // resource ARN, normalized to resource-level identity
  direction: 'OUTBOUND_CALL',
  confidence: 'HIGH' | 'MEDIUM' | 'LOW',
  discoveryMethods: ['IAM_PERMISSION' | 'ENV_VAR_PATTERN' | 'EVENT_INVOKE_CONFIG' | 'SOURCE_CODE'],
  metadata: { /* which env var, which statement, which destination, which source file, etc. */ },
}
```

## Optional source-code dependency analysis

Off by default — pass `{ enableSourceCodeAnalysis: true }` as the second
argument to `resolveDependencies()` (this is also the per-scan
`AnalysisOptions.enableSourceCodeAnalysis` flag in `analysis.model.ts`) to
turn it on. It's the most expensive discovery method by far — a network
download plus a zip scan per function — so unlike the other outbound
resolvers it is never included by default; `DependencyDiscoveryService` only
adds `SourceCodeDependencyResolver` to the active resolver list for that one
call when explicitly asked.

**What it does**, per function, only when enabled:

1. Skips immediately if the function's `PackageType` is `Image` — container
   image functions have no zip deployment package to download this way.
2. Skips immediately if the function's already-known `CodeSize` exceeds
   `maxPackageSizeBytes` — no need to even attempt a download.
3. Calls `lambda:GetFunction` to get a fresh pre-signed download URL for the
   deployment package (`Code.Location`) — fetched right before downloading,
   not reused from earlier discovery, since these URLs expire quickly.
4. Downloads the package with `package-downloader.ts`, which enforces the
   size limit against the *actual* bytes received (not just trusting the
   `CodeSize`/`Content-Length` metadata, which could be stale or wrong) and
   aborts the download the moment the limit is crossed.
5. Opens the downloaded bytes as a zip archive (via `adm-zip`, an in-process
   zip *parser* — it only reads the archive's directory structure and
   inflates entry bytes; it never interprets, imports, or runs anything it
   contains) and, for each entry with an analyzable extension
   (`.js`/`.mjs`/`.cjs`/`.ts`/`.py`), reads its text and runs
   `detectDependenciesInSource` — a pure, regex-based pattern matcher (no
   code from the package is ever executed or `eval`'d).
6. Stops early — returning whatever was found so far, not an error — the
   moment either the wall-clock budget (`maxAnalysisDurationMs`) or a hard
   cap of 500 scanned entries is reached. Individual files larger than 2 MB
   are skipped outright (implausible to be hand-written source; usually a
   bundled vendor blob).

**Detection**: recognizes AWS SDK v3 (`@aws-sdk/client-*` imports, `new
XClient(...)`), the legacy v2 SDK (`new AWS.X(...)`), and Python's boto3
(`boto3.client('x')`/`boto3.resource('x')` — note EventBridge's boto3 service
id is `events`, not `eventbridge`) for all nine requested services: S3,
DynamoDB, SQS, SNS, Lambda, Step Functions, EventBridge, Secrets Manager, and
SSM. Where a client is detected, it also looks for the matching AWS API
parameter name (`Bucket`, `TableName`, `QueueUrl`/`QueueName`, `TopicArn`,
`FunctionName`, `stateMachineArn`, `EventBusName`, `SecretId`, `Name`) paired
with a literal string value, in either JS-object or Python-kwarg/dict-key
form, to extract a concrete resource name — spec: "extract resource names
where they can be statically determined". Region/account are unknowable from
source code alone, so a bare resource name becomes a wildcarded synthetic ARN
(e.g. `arn:aws:dynamodb:*:*:table/Orders`); a literal that is already a full
ARN is used as-is. **This is a best-effort text heuristic, not an AST-based
analysis** — it does not correlate a specific call site's parameters to a
specific client instance, only "this file uses the {X} SDK, and separately
contains a `{param}: 'literal'`". A dynamic value (a variable, a template
interpolation) is never matched — only literal strings.

Every finding is tagged `discoveryMethods: ['SOURCE_CODE']` and starts at
MEDIUM confidence, following the same "static reference, not runtime proof"
principle as environment variable matches.

### A note on redaction vs. detection

`LambdaFunctionConfig.environmentVariables` may already have secret-like
values redacted (`src/utils/env-redaction.ts`, spec NFR-SEC-1) by the time
this module sees them. Since the most common real-world pattern is a
Secrets-Manager-ARN held in a variable literally named `..._SECRET_ARN` or
similar, the redaction utility was extended to **never redact a value that is
itself an ARN** — an ARN is a resource identifier, not a credential — so this
detector keeps working against the same, already-redacted config the rest of
the system uses. A bare secret *value* (not an ARN) redacted under a
secret-like key is, correctly, still not recoverable here.

### Limits (configurable)

| Limit | Default | Env var / SAM parameter |
|---|---|---|
| Max deployment package size | 50 MB | `MAX_SOURCE_CODE_PACKAGE_SIZE_BYTES` / `MaxSourceCodePackageSizeBytes` |
| Max analysis wall-clock time per function | 5000 ms | `MAX_SOURCE_CODE_ANALYSIS_DURATION_MS` / `MaxSourceCodeAnalysisDurationMs` |
| Max zip entries scanned | 500 (fixed) | — |
| Max individual file size scanned | 2 MB (fixed) | — |

Read via `src/config/application-config.ts`, same pattern as every other
environment-driven setting; also exposed as `backend/template.yaml` SAM
parameters so they're tunable per deployment without a code change.

## Dependency health signals

Once a dependency is discovered (a `DependencyRecord`), `DependencyHealthService`
(`backend/src/services/dependency-health.service.ts`) enriches it with health
indicators pulled from *that resource's own* CloudWatch namespace — a
different concern from `CloudWatchService`, which covers the analyzed
function's own metrics. Implemented "where meaningful": five target types
with well-known, broadly useful health metrics, declared in one small table,
`backend/src/services/dependency-health/health-metric-spec.ts`:

| Target type | Namespace | Dimension(s) | Metrics |
|---|---|---|---|
| SQS | `AWS/SQS` | `QueueName` | `ApproximateNumberOfMessagesVisible`, `ApproximateAgeOfOldestMessage` (both Maximum) |
| DynamoDB | `AWS/DynamoDB` | `TableName` | `ThrottledRequests`, `SystemErrors` (both Sum) |
| API Gateway | `AWS/ApiGateway` | `ApiId`, `Stage` | `4XXError`, `5XXError` (Sum), `Latency` (Average) |
| Lambda (a dependency function) | `AWS/Lambda` | `FunctionName` | `Errors`, `Throttles` (both Sum) |
| Step Functions | `AWS/States` | `StateMachineArn` (the *full ARN*, not just the name) | `ExecutionsFailed`, `ExecutionsTimedOut` (both Sum) |

A dependency of any other target type (S3, SNS, EventBridge, Kinesis,
Secrets Manager, SSM Parameter, DynamoDB Streams, Amazon MQ, MSK) has no
entry in this table yet and is simply **omitted** from the result — "no
entry" means "not covered", not "checked and found empty". Adding one later
is one new row in that table (namespace + metric list + an ARN→dimension
extractor), same registry pattern as the trigger/dependency resolvers.

**Batching**: dependencies are grouped by AWS region (parsed from each
target's ARN — a genuine cross-region dependency gets its own
`CloudWatchClient`, cached per region), then packed into `GetMetricData`
calls up to the 500-query limit per region, with the same single-bucket
`Period`-spanning-the-whole-window trick as `CloudWatchService`.

**Never fails the whole analysis over one dependency, and always marks
what's unavailable, explicitly**:
- A dependency whose type *is* covered but whose ARN can't be resolved to
  concrete CloudWatch dimensions (most commonly a wildcarded synthetic ARN
  from a low-confidence, IAM- or source-code-only outbound reference, where
  the region/account were never actually knowable) gets every metric marked
  `status: 'UNAVAILABLE'` with an explanatory `reason` — without ever
  attempting a CloudWatch call for it.
- A `GetMetricData` call that fails outright (throttling, a permissions gap)
  marks every metric for that batch's dependencies `UNAVAILABLE` with the
  underlying error as `reason`, and never blocks any other region's batch.
- A metric that CloudWatch simply returns no datapoint for is handled
  according to its statistic: a missing **Sum** (a count — `ThrottledRequests`,
  `SystemErrors`, `4XXError`, `5XXError`, `Errors`, `Throttles`,
  `ExecutionsFailed`, `ExecutionsTimedOut`) legitimately means zero
  occurrences, so it's reported as `value: 0, status: 'OK'` — the same
  reasoning `CloudWatchService` already applies to Invocations/Errors/Throttles.
  A missing **Maximum/Average** (a gauge — the two SQS `Approximate*` metrics,
  API Gateway's `Latency`) has no safe zero interpretation, so it's marked
  `status: 'UNAVAILABLE'` instead of guessing.

## Status in this repository

Inbound discovery, outbound discovery (including the optional source-code
analyzer), and dependency health enrichment are all implemented and
unit-tested (`backend/tests/unit/services/triggers/`,
`backend/tests/unit/services/dependencies/`,
`backend/tests/unit/services/dependency-health/`,
`backend/tests/unit/services/dependency-discovery.service.test.ts`, and
`backend/tests/unit/services/dependency-health.service.test.ts`). None of it
is yet called from any handler.
