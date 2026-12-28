# Target-account read-only analyzer role

Full design: [`design/DESIGN.md`](design/DESIGN.md) §10.1 ("Target account: read-only
analysis role"). Related references: [`infrastructure.md`](infrastructure.md)
(the tooling-account side — `RunAnalysisWorkerExecutionRole` /
`TargetEnvironmentInspectionRole`), [`dependency-discovery.md`](dependency-discovery.md)
(what each discovery call is for).

**Status:** implemented — `backend/target-account-role.yaml`, a standalone
CloudFormation template (no `Transform:`, no SAM) that provisions exactly one
resource: the IAM role itself. It is deployed independently of
`backend/template.yaml`, and — once real cross-account support exists (see
[`infrastructure.md`](infrastructure.md#why-two-roles-in-the-same-account-today-and-what-changes-later))
— in a *different* AWS account: the account being analyzed, not the account
running the analyzer's own Lambda/API Gateway/DynamoDB stack. Today,
`backend/template.yaml`'s `TargetEnvironmentInspectionRole` carries the
identical action set in the same account, as the interim single-account
shape — the two are kept in lock-step; a change to one's permissions should
be mirrored in the other.

## The guarantee: this role cannot modify anything

Every action granted below is a read verb — `Get*`, `List*`, or `Describe*`.
There is no `Put`, `Create`, `Update`, `Delete`, `Invoke`, `Send`, `Start`,
`Stop`, or `Tag` action anywhere in this policy, for any service. Concretely,
this role can never:

- Invoke, update the configuration of, or delete a Lambda function.
- Read an S3 object, or any DynamoDB/SQS/SNS/Kinesis *item, message, or
  record* — every data-plane action (`s3:GetObject`, `dynamodb:GetItem`/
  `Query`/`Scan`, `sqs:ReceiveMessage`, `kinesis:GetRecords`, etc.) is
  absent. Only configuration/metadata-plane actions are granted.
- Change an IAM role's trust policy or permissions, or any other resource's
  configuration.
- Start a Step Functions execution, publish to an SNS topic, send an SQS
  message, or put a CloudWatch metric/event.

A reviewer can verify this directly: every `Action` in
`backend/target-account-role.yaml` matches `^(lambda:List|lambda:Get|iam:List|iam:Get|cloudwatch:GetMetricData|s3:GetBucketNotification|dynamodb:Describe|dynamodb:List|sqs:GetQueueAttributes|sns:List|sns:GetTopicAttributes|events:Describe|events:ListTargetsByRule|apigateway:GET|states:Describe|kinesis:DescribeStreamSummary)$`
— no exceptions.

## Permission-by-permission rationale

Each row cites the exact source file that calls the action today (**ACTIVE**),
or the specific planned capability it's reserved for (**RESERVED** — see
"Reserved permissions" below for what that means and doesn't mean).

| Service | Action | Resource scope | Status | Why |
|---|---|---|---|---|
| Lambda | `lambda:ListFunctions` | `*` (only Lambda action here that must be — function ARNs aren't known before a scan enumerates them) | ACTIVE | Discover every function in the account/region — spec FR-DISC-1..3. `lambda-discovery.service.ts` |
| Lambda | `lambda:GetFunction` | `function:*` | ACTIVE | Per-function configuration, tags, reserved concurrency, and (a pre-signed download URL, never used to invoke or modify the function) code location — spec FR-CFG-1..10. `lambda-discovery.service.ts`; also `dependencies/source-code-dependency.resolver.ts`, only when a scan opts into the disabled-by-default source-code analyzer (see [`dependency-discovery.md`](dependency-discovery.md)) |
| Lambda | `lambda:GetPolicy` | `function:*` | ACTIVE | The function's resource-based policy — infers S3/SNS/EventBridge/API Gateway triggers from the `SourceArn` condition each service attaches — spec FR-DEP-1/2/5..8. `dependency-discovery.service.ts` |
| Lambda | `lambda:GetFunctionEventInvokeConfig` | `function:*` | ACTIVE | Configured on-success/on-failure destinations and async retry attempts — spec FR-DEP-3/4, and the async-invoke resilience check. `dependencies/event-invoke-config-dependency.resolver.ts`, `resilience/lambda-async-invoke-controls.detector.ts` |
| Lambda | `lambda:ListEventSourceMappings` | `function:*` | ACTIVE | SQS/Kinesis/DynamoDB-Streams/Amazon-MQ/MSK triggers configured as event source mappings. `triggers/event-source-mapping-trigger.resolver.ts` |
| CloudWatch | `cloudwatch:GetMetricData` | `*` (CloudWatch metric actions don't support resource-level permissions at all — an AWS/IAM platform limitation, not a choice made here) | ACTIVE | The analyzed function's own invocation/error/throttle/duration/concurrency metrics (spec FR-MET-1..4), plus every dependency-health signal in `dependency-health.service.ts` (SQS depth, DynamoDB throttling, API Gateway latency/5xx, a dependency Lambda's own error rate, Step Functions failures) — all read via this one action against each service's own CloudWatch namespace. `cloudwatch.service.ts`, `dependency-health.service.ts` |
| IAM | `iam:ListRolePolicies` | `role/*` | ACTIVE | Enumerate a function's execution role's inline policies — spec FR-DEP-4. `dependencies/iam-policy-dependency.resolver.ts` |
| IAM | `iam:GetRolePolicy` | `role/*` | ACTIVE | Read one inline policy's document. Same file |
| IAM | `iam:ListAttachedRolePolicies` | `role/*` | ACTIVE | Enumerate a role's attached managed policies (customer and AWS-managed alike). Same file |
| IAM | `iam:GetPolicy`, `iam:GetPolicyVersion` | `policy/*` (the `*` account segment also matches AWS-managed policies, which live under the literal `aws` pseudo-account — e.g. `AWSLambdaBasicExecutionRole`) | ACTIVE | Read an attached managed policy's current document. Same file |
| S3 | `s3:GetBucketNotification` | `arn:aws:s3:::*` (bucket-level; note the action name doesn't include "Configuration" despite the API operation being `GetBucketNotificationConfiguration` — an S3 IAM-action-vs-API-name quirk) | ACTIVE | The bucket's notification configuration, to enrich an S3→Lambda trigger (identified via `lambda:GetPolicy` above) with its specific event types/filters — spec FR-DEP-5. `triggers/s3-trigger.resolver.ts` |
| DynamoDB | `dynamodb:DescribeTable`, `dynamodb:DescribeStream`, `dynamodb:ListStreams` | `table/*` | RESERVED | See "Reserved permissions" below |
| SQS | `sqs:GetQueueAttributes` | `arn:aws:sqs:*:<account>:*` | ACTIVE | A queue's own redrive/DLQ policy — distinct from the *Lambda function's* DLQ — one finding per unique SQS dependency (inbound trigger or outbound call). `resilience/sqs-controls.detector.ts` |
| SNS | `sns:ListSubscriptionsByTopic` | `arn:aws:sns:*:<account>:*` | ACTIVE | The specific subscription ARN for an SNS→Lambda trigger (topic identified via `lambda:GetPolicy` above) — spec FR-DEP-6. `triggers/sns-trigger.resolver.ts` |
| SNS | `sns:GetTopicAttributes` | same | RESERVED | See "Reserved permissions" below |
| EventBridge | `events:DescribeRule` | `arn:aws:events:*:<account>:rule/*` | ACTIVE | A rule's own schedule/pattern, for an EventBridge→Lambda trigger (rule identified via `lambda:GetPolicy` above) — spec FR-DEP-7. `triggers/eventbridge-trigger.resolver.ts` |
| EventBridge | `events:ListTargetsByRule` | same | ACTIVE | This function's specific target configuration on that rule — retry policy, DLQ, input transform. Same file |
| API Gateway | `apigateway:GET` | `arn:aws:apigateway:*::/restapis/*` | ACTIVE | The API's friendly name, for an API Gateway→Lambda trigger (integration identified via `lambda:GetPolicy`'s `SourceArn` above) — spec FR-DEP-8. `triggers/api-gateway-trigger.resolver.ts`. See "API Gateway's IAM action model" below — this is the only read action this service exposes |
| Step Functions | `states:DescribeStateMachine` | `arn:aws:states:*:<account>:stateMachine:*` | ACTIVE | Whether a state machine's own definition uses `Retry`/`Catch` on any state — one finding per unique Step Functions dependency. `resilience/step-functions-controls.detector.ts` |
| Kinesis | `kinesis:DescribeStreamSummary` | `arn:aws:kinesis:*:<account>:stream/*` | RESERVED | See "Reserved permissions" below |

## Reserved permissions

Four actions are granted even though no code path calls them today. This is
a deliberate, narrow exception to "only grant what's used" — each is scoped
to metadata/configuration only (never data), and each maps to a specific,
already-documented near-term capability rather than a speculative "might be
useful someday":

- **`dynamodb:DescribeTable`, `dynamodb:DescribeStream`, `dynamodb:ListStreams`**
  — DynamoDB dependency *health metrics* already work today via
  `cloudwatch:GetMetricData` against the `AWS/DynamoDB` namespace (covered
  above). These three actions are for what CloudWatch can't provide: table
  metadata (e.g. billing mode) for a future risk factor, and confirming a
  `DYNAMODB_STREAMS` dependency's stream is actually *enabled* — today, a
  DynamoDB Streams dependency inferred from an event source mapping or an
  IAM permission is trusted at whatever confidence that discovery method
  already assigns, the same way every other dependency type works; these
  actions would let that specific case be corroborated the way `lambda:GetPolicy`
  corroborates inbound triggers.
- **`sns:GetTopicAttributes`** — for a future SNS delivery-retry-policy
  detector, parallel to the existing `SqsControlsDetector`/
  `StepFunctionsControlsDetector` pattern in
  `resilience/resilience-control-detector.ts`'s registry (no
  `SnsControlsDetector` exists yet — see
  [`architecture.md`](architecture.md)'s status table).
- **`kinesis:DescribeStreamSummary`** — for the Kinesis dependency-health
  spec [`architecture.md`](architecture.md) already lists as planned
  ("S3/SNS/EventBridge/Kinesis/Secrets Manager/SSM Parameter health specs
  \[...\] not yet built").

If a reserved action's planned capability is later dropped instead of built,
remove the action along with it — an unused grant that's outlived its
justification is exactly what a least-privilege review should catch.

## Considered and excluded

These were in earlier drafts of this policy and were removed — listed here
so a future reviewer doesn't wonder whether they were simply forgotten:

- **`iam:GetRole`** — nothing in this codebase reads a role's own metadata
  or trust policy; `iam-policy-dependency.resolver.ts` only ever reads a
  role's *permission* policies (`ListRolePolicies`/`GetRolePolicy`/
  `ListAttachedRolePolicies`/`GetPolicy`/`GetPolicyVersion`, all granted
  above).
- **`cloudwatch:ListMetrics`** — every metric this tool reads has fully
  known dimensions ahead of time (function name, queue URL, table name,
  ...) computed from already-discovered resources, so nothing needs to
  *enumerate* available metrics first; `cloudwatch:GetMetricData` alone
  covers every call site.
- **`events:ListRules`** — every EventBridge rule this tool needs is already
  named by the target function's own resource policy (via `lambda:GetPolicy`);
  nothing scans the account's full rule list.
- **`states:ListStateMachines`** — every state machine ARN this tool needs
  already comes from a discovered dependency's own `targetId`; nothing
  enumerates the account's full state machine list.

## API Gateway's IAM action model

API Gateway (v1/REST) authorizes access differently from every other
service in this policy: read access to *any* resource under a REST API —
the API itself, its resources, methods, stages, and more — is gated by one
HTTP-method-shaped action, `apigateway:GET`, against a resource path like
`arn:aws:apigateway:<region>::/restapis/<api-id>/...`. There is no
per-operation action like `apigateway:GetRestApi` to grant instead. Scoping
the resource to `/restapis/*` still meaningfully excludes the sibling
`apigateway:POST`/`PUT`/`DELETE` actions this same model would otherwise
require separate (and, for this tool, entirely unused) grants for — those
are what would let a caller *create or modify* API Gateway resources, and
they are not present anywhere in this policy.

## Trust policy: confused-deputy protection

The role's `AssumeRolePolicyDocument` trusts exactly one principal
(`TrustedPrincipalArn` — the tooling account's `RunAnalysisWorkerExecutionRole`,
never a whole account, an OU, or `*`) **and** requires a matching
`sts:ExternalId` on every `AssumeRole` call. Trusting a principal ARN alone
isn't sufficient: if the analyzer service assumes roles for many customers,
IAM trust alone can't stop *that* principal from being tricked into
assuming customer B's role while acting on behalf of customer A (the
"confused deputy" problem — design/DESIGN.md §10). A per-target-account
`ExternalId`, generated once and shared with the analyzer operator
out-of-band, closes that gap: the analyzer only ever calls `AssumeRole` with
the specific `ExternalId` it was configured with for that one account.

`MaxSessionDuration` defaults to 3600 seconds (one hour, the
`AWS::IAM::Role` minimum) — design/DESIGN.md §10's "session duration minimized";
one hour comfortably covers a single analysis run without leaving a
long-lived credential window open.

## Deploying

```bash
aws cloudformation deploy \
  --template-file backend/target-account-role.yaml \
  --stack-name weaklink-target-role \
  --capabilities CAPABILITY_NAMED_IAM \
  --parameter-overrides \
      TrustedPrincipalArn=arn:aws:iam::<TOOLING_ACCOUNT_ID>:role/weaklink-worker-exec-<stage> \
      ExternalId=<per-account-random-value>
```

Deployed once per account being analyzed (directly, or — for onboarding many
accounts at once — as a CloudFormation StackSet, per design/DESIGN.md §10.1). The
stack's `RoleArn` output is what the analyzer operator configures as
`TargetEnvironmentRoleArn` when deploying `backend/template.yaml` for that
account (today: the same account; see
[`infrastructure.md`](infrastructure.md) for what changes once this becomes
genuinely cross-account).
