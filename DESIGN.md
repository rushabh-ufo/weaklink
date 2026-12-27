# Weaklink — System Design

**Status:** Draft v1.0
**Traces to:** [SPECIFICATION.md](SPECIFICATION.md) (approved requirements)
**Document owner:** rushabh_ufo@yahoo.com
**Last updated:** 2026-09-02

> This document is a technical design only. No implementation code is included. IAM policy and API shapes shown below are illustrative design artifacts (the standard way AWS architectures are specified), not deployable code.

---

## 1. Design overview and key decisions

The tool evolves from the spec's "on-demand CLI batch process" into a hosted, serverless, multi-tenant-capable web application, while preserving every requirement from the approved spec (read-only, deterministic scoring, partial-failure isolation, redaction, auditability).

Three decisions shape everything below:

1. **A full scan is a long-running async job, not a synchronous API call.** Analyzing 500+ functions (NFR-PERF-1, ~30 min) exceeds both API Gateway's 29s integration timeout and a single Lambda's 15-min limit. The design uses **AWS Step Functions** as the orchestrator, with the API layer only ever creating/reading job records, never blocking on the work itself.
2. **The analyzer's own account (the "tooling account") is logically separate from the account(s) being analyzed.** Access to a target account happens exclusively via `sts:AssumeRole` into a customer-deployed, read-only IAM role. This is what makes multi-account support (§13) a natural extension rather than a rewrite, and it keeps the analyzer's own permissions minimal regardless of how many accounts it analyzes.
3. **Bedrock is an optional, additive enrichment layer, never the source of truth for the risk score.** Scoring must stay deterministic and auditable (spec FR-RISK-5, NFR-AUDIT-1); an LLM is not deterministic across calls. Bedrock, when enabled, only rephrases/prioritizes the already-computed, rule-based factors and recommendations into narrative text — it never invents a score or a dependency.

---

## 2. Component architecture

```mermaid
flowchart TB
    subgraph Client
        UI[React SPA<br/>S3 + CloudFront]
    end

    subgraph EdgeAuth["Edge / Auth"]
        CF[CloudFront]
        Cognito[Cognito User Pool]
        WAF[AWS WAF]
        APIGW[API Gateway<br/>REST/HTTP API]
    end

    subgraph API["API Lambdas (thin, fast)"]
        ScanAPI[Scan Create/Status/List]
        ResultsAPI[Results/Graph/Export]
        AccountAPI[Account Registration]
    end

    subgraph Orchestration["Step Functions — Scan State Machine"]
        Discover[Discovery Task]
        MapState["Distributed Map<br/>(per-function pipeline)"]
        Aggregate[Aggregate + Rollup Task]
    end

    subgraph Workers["Per-function Worker Lambdas (inside Map)"]
        ConfigFn[Config Fetcher]
        DepFn[Dependency Resolver]
        MetricsFn[Metrics Fetcher]
        ScoreFn[Risk Scorer]
        RecFn[Recommendation Engine]
    end

    subgraph Enrich["Optional Enrichment"]
        BedrockFn[Narrative Generator Lambda]
        Bedrock[(Amazon Bedrock)]
    end

    subgraph Data["Data Layer"]
        DDB[(DynamoDB<br/>results table)]
        S3Raw[(S3<br/>raw payload store)]
        Secrets[(Secrets Manager<br/>external IDs)]
    end

    subgraph Target["Target AWS Account(s)"]
        Role[[Read-only IAM Role<br/>trust: tooling account + ExternalId]]
        AWSAPIs[Lambda / CloudWatch / IAM /<br/>S3 / SQS / SNS / EventBridge /<br/>API GW / Step Functions / Kinesis]
    end

    UI --> CF --> APIGW
    APIGW --> Cognito
    WAF --> APIGW
    APIGW --> ScanAPI & ResultsAPI & AccountAPI
    ScanAPI -- StartExecution --> Orchestration
    ScanAPI <--> DDB
    ResultsAPI <--> DDB
    ResultsAPI <--> S3Raw
    AccountAPI <--> DDB
    AccountAPI <--> Secrets

    Discover -- AssumeRole --> Role
    Discover --> MapState
    MapState --> ConfigFn --> DepFn --> MetricsFn --> ScoreFn --> RecFn
    ConfigFn -- AssumeRole session --> Role
    DepFn -- AssumeRole session --> Role
    MetricsFn -- AssumeRole session --> Role
    Role --> AWSAPIs
    RecFn --> Aggregate
    Aggregate --> DDB
    Aggregate --> S3Raw
    Aggregate -.optional.-> BedrockFn --> Bedrock
    BedrockFn --> DDB
```

### 2.1 Component responsibilities

| Component | Responsibility | Notes |
|---|---|---|
| **React SPA** (S3 + CloudFront) | Scan submission, progress view, per-function drill-down, graph visualization, exports | Static hosting; no server-rendered secrets |
| **Cognito User Pool** | Human authentication for the SPA | JWT bearer tokens to API Gateway |
| **AWS WAF** | Rate limiting, common web exploit protection in front of API Gateway | |
| **API Gateway** | Thin, synchronous REST surface: create/read jobs, read results, never runs the scan itself | Cognito authorizer + IAM authorizer (for CI/machine callers) |
| **API Lambdas** | Validate request, write/read DynamoDB job or result records, start Step Functions executions | Fast (<1s), no AWS discovery work happens here |
| **Step Functions state machine** | Orchestrates the whole scan: discovery → per-function pipeline (Distributed Map) → aggregation → persistence | Owns retries, concurrency limits, partial-failure isolation |
| **Discovery Task (Lambda)** | Assumes the target role, lists/filters Lambda functions, writes the work-item list Distributed Map will iterate | One per scan |
| **Config Fetcher (Lambda)** | Fetches one function's full configuration (spec §3.2) | Per-function, run inside Map |
| **Dependency Resolver (Lambda)** | Runs the multi-method dependency discovery (spec §3.3) for one function | Per-function, run inside Map |
| **Metrics Fetcher (Lambda)** | Batched CloudWatch `GetMetricData` calls (spec §3.4) | Batches across functions where possible (§12) |
| **Risk Scorer (Lambda)** | Applies the versioned scoring config to one function's gathered data (spec §3.5) | Pure function of its inputs — deterministic |
| **Recommendation Engine (Lambda)** | Rule-based recommendation generation (spec §3.6) | Deterministic, rule-table driven |
| **Narrative Generator (Lambda, optional)** | Calls Bedrock to phrase/summarize the already-computed factors and recommendations | Additive only; disabled = templated text fallback |
| **Aggregate + Rollup (Lambda)** | Builds the account-wide summary and dependency graph from all per-function results; writes final scan status | End of state machine |
| **DynamoDB** | System of record for scan jobs, function analyses, dependency edges, scores, recommendations | Single table, on-demand capacity |
| **S3 (raw payload store)** | Large/raw artifacts: full IAM policy documents, full metric datapoint series, full environment variable sets (redacted or KMS-encrypted opt-in), export files | Keeps DynamoDB items small and fast |
| **Secrets Manager** | Per-target-account `ExternalId` and any non-AWS-native secrets | Never the AssumeRole credentials themselves — those are ephemeral STS tokens, never stored |
| **Target account IAM role** | Read-only role the analyzer assumes; the only door into customer data | Deployed to each target account (§10, §13) |
| **Amazon Bedrock** | Optional LLM used strictly for narrative phrasing of pre-computed, structured results | Never receives raw account credentials or unredacted secrets |

---

## 3. Request flow (scan lifecycle)

```mermaid
sequenceDiagram
    actor User
    participant UI as React SPA
    participant APIGW as API Gateway
    participant ScanAPI as Scan API Lambda
    participant SFN as Step Functions
    participant DDB as DynamoDB
    participant Target as Target Account (via AssumeRole)

    User->>UI: Click "Run scan" (account, region, scope)
    UI->>APIGW: POST /scans {accountId, region, scope}
    APIGW->>ScanAPI: invoke (Cognito-authenticated)
    ScanAPI->>DDB: Conditional put ScanJob (status=PENDING)
    ScanAPI->>SFN: StartExecution(scanId, accountId, region, scope)
    ScanAPI-->>APIGW: 202 Accepted {scanId}
    APIGW-->>UI: 202 {scanId}
    UI->>UI: Begin polling GET /scans/{scanId}

    SFN->>Target: AssumeRole (ExternalId) + ListFunctions
    SFN->>DDB: update ScanJob (status=RUNNING, totalFunctions=N)
    par Distributed Map (bounded concurrency)
        SFN->>Target: per function: Get config, resolve deps, get metrics
        SFN->>SFN: score + recommend (per function)
        SFN->>DDB: put FunctionAnalysis item (per function, as it completes)
    end
    SFN->>SFN: Aggregate: build summary + graph
    SFN->>DDB: put ScanSummary + GraphEdges, update ScanJob (status=COMPLETED|PARTIAL)

    loop until terminal status
        UI->>APIGW: GET /scans/{scanId}
        APIGW->>ScanAPI: invoke
        ScanAPI->>DDB: get ScanJob
        ScanAPI-->>UI: status, progress %, partial-failure count
    end
    UI->>APIGW: GET /scans/{scanId}/functions, /graph, /summary
    APIGW->>ResultsAPI: invoke
    ResultsAPI->>DDB: query
    ResultsAPI-->>UI: results
```

Key properties this flow guarantees:

- The user gets a `scanId` back in well under a second; the 30-minute analysis happens entirely off the API request path.
- Results are written **incrementally per function**, so the UI can show partial progress and even partial results before the scan fully completes.
- A crashed or throttled individual function analysis never blocks the others (Distributed Map's per-item isolation — detailed in §11).

---

## 4. Dependency discovery flow

This is the pipeline stage with the most nuance from the spec (FR-DEP-1..8). It runs once per function, inside the Map state, and produces a **merged, de-duplicated** dependency list.

```mermaid
flowchart LR
    Start([Function ARN]) --> ESM[Event Source Mappings<br/>lambda:ListEventSourceMappings]
    Start --> Policy[Resource Policy<br/>lambda:GetPolicy]
    Start --> Triggers[Service-side trigger config<br/>S3 notif / EventBridge rules /<br/>API GW routes / Step Functions / ALB]
    Start --> EnvScan[Environment Variable Scan<br/>pattern match: ARNs, bucket names,<br/>queue URLs, table names, function names]
    Start --> IAMScan[IAM Policy Scan<br/>inline + attached managed policies<br/>on the execution role]

    ESM --> Candidate1[Candidate: CONFIRMED,<br/>method=event_source_mapping]
    Policy --> Candidate2[Candidate: CONFIRMED,<br/>method=resource_policy]
    Triggers --> Candidate3[Candidate: CONFIRMED,<br/>method=service_trigger_config]
    EnvScan --> Candidate4[Candidate: INFERRED,<br/>method=env_var_pattern,<br/>confidence=medium]
    IAMScan --> Candidate5[Candidate: INFERRED,<br/>method=iam_permission,<br/>confidence=low]

    Candidate1 & Candidate2 & Candidate3 & Candidate4 & Candidate5 --> Merge{Merge by<br/>target ARN/identifier}
    Merge --> Dedup[Single DependencyRecord per target:<br/>type, direction, discoveryMethods[],<br/>highest confidence wins]
    Dedup --> Out([Dependency list for this function])
```

### 4.1 Per-source-type strategy (extensibility point, NFR-EXT-1)

Each discovery method is implemented as an independent, pluggable resolver behind a common interface (`DiscoveryResolver: (function, assumedRoleCreds) -> Candidate[]`), so adding a new dependency target type (e.g., RDS, Secrets Manager, ElastiCache) means writing one new resolver, not touching the merge/scoring/graph logic:

| Method | Resolver inputs | Target types it can surface |
|---|---|---|
| Event source mapping | `ListEventSourceMappings` | SQS, Kinesis, DynamoDB Streams, MSK |
| Resource policy | `GetPolicy` on the function | Any service with an invoke permission statement (S3, SNS, EventBridge, API GW, ALB) |
| Service-side trigger config | Per-service describe calls (`s3:GetBucketNotificationConfiguration`, `events:ListRuleNamesByTarget`/`ListTargetsByRule`, `apigateway:GET` on integrations, `states:DescribeStateMachine` + list executions' task definitions) | S3, EventBridge, API Gateway, Step Functions |
| Environment variable scan | Regex/format matchers against env var values (ARN grammar, S3 bucket naming rules, SQS queue URL format, table name conventions, Lambda function name/ARN format) | Any — heuristic, always flagged INFERRED |
| IAM policy scan | Parse `iam:GetRolePolicy` (inline) + `iam:ListAttachedRolePolicies` + `iam:GetPolicyVersion` (managed), extract `Action`/`Resource` pairs | Any — heuristic, always flagged INFERRED, lowest confidence |

### 4.2 Merge rule

Candidates are grouped by normalized target identifier (ARN, or resolved-to-ARN name). A merged `DependencyRecord`:

- keeps the **union** of all `discoveryMethods` that found it (spec FR-DEP-8),
- takes the **highest confidence** among contributing methods (`CONFIRMED` if any confirmed method found it, else `INFERRED`),
- records direction (`INBOUND_TRIGGER` vs `OUTBOUND_CALL`) — a target can appear as both (e.g., a function reads *and* writes to the same SQS queue), represented as two directed edges sharing the same target node in the graph.

---

## 5. Risk analysis pipeline

End-to-end stage sequence for a single function, run inside one Distributed Map iteration:

```mermaid
flowchart TD
    A[1. Config Fetcher] --> B[2. Dependency Resolver]
    B --> C[3. Metrics Fetcher]
    C --> D[4. Risk Scorer]
    D --> E[5. Recommendation Engine]
    E --> F{Bedrock narrative<br/>enabled for this scan?}
    F -- yes --> G[6a. Narrative Generator]
    F -- no --> H[6b. Templated text fallback]
    G --> I[7. Write FunctionAnalysis to DynamoDB]
    H --> I
```

1. **Config Fetcher** — spec §3.2, one function's full configuration snapshot; redaction of secret-like env var keys happens **here**, before anything is persisted (NFR-SEC-1 applied at write time, not display time, since results are now stored durably).
2. **Dependency Resolver** — §4 above.
3. **Metrics Fetcher** — spec §3.4; batched `GetMetricData` (up to 500 metric queries per call) across the function's metric set to minimize CloudWatch API calls.
4. **Risk Scorer** — pure function: `score(config, dependencies, metrics, scoringConfigVersion) -> {score, tier, factorBreakdown[]}`. Reads its weights/thresholds from a versioned config object (S3 or DynamoDB `ScoringModel` item), never hardcoded, satisfying FR-RISK-2 and NFR-MAINT-1. Deterministic and side-effect-free — the same inputs always produce the same output (FR-RISK-5), which is also what makes it trivially unit-testable later.
5. **Recommendation Engine** — pure function: `recommend(factorBreakdown[], recommendationRules) -> Recommendation[]`, ranked per FR-REC-3. Also deterministic and rule-table driven.
6. **Narrative Generator (optional, §8)** — takes the *already-final* score, tier, factor breakdown, and ranked recommendations, and asks Bedrock only to produce human-readable prose (an explanation paragraph, and optionally reworded recommendation text). It cannot alter the score, tier, or the set/order of recommendations — those are locked before this step runs.
7. **Persistence** — one `FunctionAnalysis` item written to DynamoDB per function, plus large raw payloads (full metric datapoints, full IAM policy JSON) written to S3 with a pointer stored in the DynamoDB item.

### 5.1 Scan-level aggregation (after the Map completes)

The **Aggregate + Rollup** task runs once, after all per-function items have completed (successfully or with a recorded failure):

- Computes the account-wide summary (counts per tier, top-N riskiest functions — via a DynamoDB GSI query, not re-scanning all items).
- Builds the dependency graph: one node per function + one node per distinct dependency target, one directed edge per `DependencyRecord`, colored by the source function's risk tier.
- Finalizes `ScanJob` status: `COMPLETED` (all functions analyzed), `PARTIAL` (some failed — count and reasons attached), or `FAILED` (systemic failure, e.g., AssumeRole itself failed).

---

## 6. Data model

### 6.1 DynamoDB — single table, on-demand capacity

**Table:** `Weaklink`

| Item type | PK | SK | Key attributes |
|---|---|---|---|
| Account registration | `ACCOUNT#<accountId>` | `META` | roleArn, externalIdRef (Secrets Manager ARN), alias, registeredAt, defaultRegions[] |
| Scan job | `ACCOUNT#<accountId>#REGION#<region>` | `SCAN#<scanId>` | status, requestedBy, startTime, endTime, scopeFilter, lookbackWindowDays, scoringModelVersion, totalFunctions, completedCount, failedCount |
| Function analysis | `SCAN#<scanId>` | `FUNCTION#<functionArn>` | configSnapshot (redacted), riskScore, riskTier, factorBreakdown[], recommendations[], narrative (optional), analysisStatus (`COMPLETE`/`PARTIAL`/`FAILED`), errorReason, s3RawPointer |
| Dependency edge | `SCAN#<scanId>` | `DEP#<sourceFunctionArn>#<targetId>` | targetType, targetId, direction, discoveryMethods[], confidence |
| Scan summary | `SCAN#<scanId>` | `SUMMARY` | tierCounts, topRiskFunctions[], dependencyTypeDistribution |
| Scoring model version | `MODEL` | `VERSION#<version>` | weights, thresholds, effectiveFrom |

**Global Secondary Indexes:**

| GSI | PK | SK | Access pattern it serves |
|---|---|---|---|
| GSI1 (risk ranking) | `SCAN#<scanId>` | `TIER#<tier>#SCORE#<paddedScore>` | "Top N highest-risk functions in this scan" (summary report, FR-OUT-1) |
| GSI2 (account history) | `ACCOUNT#<accountId>#REGION#<region>` | `SCAN#<startTime>` | "List past scans for this account/region" (trend tracking, §13) |
| GSI3 (campaign rollup, future) | `CAMPAIGN#<campaignId>` | `SCAN#<accountId>#<region>` | Multi-account/multi-region rollups (§13) |

### 6.2 S3 — raw/large payload store

Bucket `weaklink-raw-<accountId>`, prefixed by `scanId/functionArn/`:

- Full CloudWatch metric datapoint series (beyond the summarized avg/p50/p99/max kept in DynamoDB).
- Full IAM policy documents (inline + managed) used for the IAM-inference resolver.
- Unredacted environment variables — **only** written here, KMS-encrypted with a customer-managed key, and **only** when the explicit opt-in flag is set for that scan (NFR-SEC-1). Absent opt-in, this object is never created.
- Generated export files (HTML/CSV reports) — served via short-lived pre-signed URLs, never public.

Rationale for the DynamoDB/S3 split: DynamoDB items have a 400KB limit and are optimized for query access patterns (list, filter, sort); large or rarely-queried-in-bulk blobs belong in S3 with a pointer, keeping every DynamoDB item small and every query fast and cheap.

### 6.3 Secrets Manager

One secret per registered target account, holding only the `ExternalId` used in the AssumeRole trust condition (never the assumed-role credentials themselves, which are always ephemeral STS tokens held in Lambda memory for the life of one invocation and never persisted — NFR-SEC-3).

---

## 7. API interfaces

Exposed via API Gateway (HTTP API), Cognito-authorized for the SPA, IAM-authorized (SigV4) for machine/CI callers.

| Method & path | Purpose | Sync/Async |
|---|---|---|
| `POST /accounts` | Register a target account (roleArn, externalId, alias, default region list) | Sync |
| `GET /accounts` | List registered accounts | Sync |
| `POST /scans` | Start a scan: `{accountId, region, scope?: {namePrefix, tags, functionArns[]}, options?: {lookbackDays, includeUnredactedEnvVars, enableNarrative}}` → `202 {scanId}` | Async (kicks off Step Functions) |
| `GET /scans/{scanId}` | Scan status/progress: `{status, totalFunctions, completedCount, failedCount, startTime, endTime}` | Sync (reads DynamoDB) |
| `GET /scans/{scanId}/summary` | Account-wide summary report | Sync |
| `GET /scans/{scanId}/functions` | Paginated function list, filterable/sortable by tier/score/name | Sync |
| `GET /scans/{scanId}/functions/{functionArn}` | Full per-function detail: config, dependencies, metrics, score breakdown, recommendations, narrative | Sync |
| `GET /scans/{scanId}/graph` | Graph export (JSON nodes/edges; `?format=dot` for Graphviz) | Sync |
| `GET /scans/{scanId}/export?format=csv\|html` | Generates/returns a pre-signed S3 URL to the export file | Sync (triggers on-demand generation if not cached) |
| `GET /accounts/{accountId}/scans` | Scan history for an account (all regions, or `?region=`) | Sync |
| `DELETE /scans/{scanId}` | Delete a scan's results (data retention/cleanup) | Sync |

All responses use a consistent error envelope: `{ "code": "SCAN_NOT_FOUND", "message": "...", "requestId": "..." }`, with standard HTTP status codes (400 validation, 401/403 auth, 404 not found, 409 conflict — e.g., duplicate concurrent scan for the same account/region, 429 throttled, 500/502 upstream failure).

---

## 8. Amazon Bedrock — optional AI-enriched recommendations

Design stance: **Bedrock enriches presentation, never determines outcome.**

- Trigger: per-scan opt-in flag `options.enableNarrative` (default `false` — the tool is fully functional and fully explainable without it).
- Input to the model: the *already-finalized*, structured `factorBreakdown[]` and ranked `recommendations[]` for one function — never raw AWS API responses, never unredacted environment variables, never credentials.
- Output: a `narrative` string (plain-language explanation) and optionally reworded/contextualized recommendation text — stored as additive fields alongside (not replacing) the structured data, so a UI or export can always fall back to the deterministic rule-based text.
- Model access: a single Lambda (`Narrative Generator`) with an IAM policy scoped to `bedrock:InvokeModel` on one specific, pinned model ARN — no other Lambda in the system has Bedrock permissions.
- Failure handling: if Bedrock is unavailable, throttled, or returns an error, the pipeline falls back to templated text and marks `narrativeSource: "template"` vs `"bedrock"` — the scan never fails or blocks on this step (matches FR-OPS-4's partial-failure-isolation philosophy).
- Auditability: `narrativeSource` and the Bedrock model ID/version used are recorded per function, so a report reader always knows whether wording was LLM-assisted.

---

## 9. Security model

| Layer | Control |
|---|---|
| Frontend → API | Cognito-issued JWT required on every call (except health check); CloudFront + WAF in front of both the SPA origin and the API |
| API → Orchestration | API Lambdas only ever start/read Step Functions executions and DynamoDB items — they never hold cross-account credentials |
| Orchestration → Target account | Exclusively via `sts:AssumeRole` with a required `ExternalId` condition (confused-deputy protection); session duration minimized (e.g., 1 hour); credentials held only in the invoking Lambda's memory for that single invocation, never logged, never persisted (NFR-SEC-3) |
| Target account role | Read-only only (§10); trust policy scoped to specific tooling-account Lambda execution role ARNs, not the whole account |
| Data at rest | DynamoDB encrypted with a KMS CMK; S3 buckets encrypted (SSE-KMS), public access blocked, bucket policies deny non-TLS requests |
| Data in transit | TLS enforced everywhere (API Gateway, CloudFront, S3, DynamoDB, Bedrock endpoints) |
| Secret handling | Env var values matching secret-like key patterns are redacted **before** the first write to any datastore (not just at render time); unredacted values, if explicitly opted into, go to a separate KMS-encrypted S3 object, never DynamoDB |
| Least privilege | Every Lambda has its own narrowly-scoped execution role (§10) — no shared "do everything" role |
| Auditability | CloudTrail enabled in the tooling account for all `AssumeRole` calls into target accounts and all Bedrock invocations; every scan record stores which scoring-model version and which IAM/data snapshot produced it |
| Multi-tenancy isolation (future, §13) | Every DynamoDB key and S3 prefix is namespaced by `accountId` (and later `region`/`campaignId`), and API authorization checks the caller's registered-account access before any read |

---

## 10. IAM permissions

### 10.1 Target account: read-only analysis role (deployed per analyzed account)

Trust policy (illustrative shape):

```json
{
  "Version": "2012-10-17",
  "Statement": [{
    "Effect": "Allow",
    "Principal": { "AWS": "arn:aws:iam::<TOOLING_ACCOUNT_ID>:role/weaklink-worker-*" },
    "Action": "sts:AssumeRole",
    "Condition": { "StringEquals": { "sts:ExternalId": "<per-account external id>" } }
  }]
}
```

Permission policy — same minimal action set defined in the spec (NFR-SEC-2), unchanged by this design:
`lambda:List*`, `lambda:Get*`, `cloudwatch:GetMetricData`, `cloudwatch:ListMetrics`, `iam:GetRole`, `iam:GetRolePolicy`, `iam:ListAttachedRolePolicies`, `iam:GetPolicy`, `iam:GetPolicyVersion`, `s3:GetBucketNotificationConfiguration`, `sqs:GetQueueAttributes`, `sns:GetTopicAttributes`, `events:ListRules`, `events:ListTargetsByRule`, `apigateway:GET`, `states:DescribeStateMachine`, `states:ListStateMachines`, `kinesis:DescribeStreamSummary`.

Deployment: shipped as a CloudFormation template the customer applies to each account, or as a **CloudFormation StackSet** when onboarding many accounts at once (directly supports §13).

### 10.2 Tooling account: per-Lambda execution roles (least privilege, one role per function)

| Lambda | Permissions |
|---|---|
| Discovery Task | `sts:AssumeRole` (target role only), DynamoDB write (ScanJob item) |
| Config Fetcher / Dependency Resolver / Metrics Fetcher | `sts:AssumeRole` (target role only) — no direct AWS permissions of their own beyond assuming the target role and writing their DynamoDB item |
| Risk Scorer / Recommendation Engine | DynamoDB read (scoring model, prior stage's output) / write (own output) only — no AWS account access at all |
| Narrative Generator | `bedrock:InvokeModel` on one pinned model ARN; DynamoDB read/write on its own field |
| Aggregate + Rollup | DynamoDB read (all function items for the scan, via Query) / write (summary, graph edges, job status) |
| API Lambdas | DynamoDB read/write scoped to the table; `states:StartExecution`/`DescribeExecution` scoped to the one state machine; S3 read (pre-signed URL generation) |
| Step Functions execution role | `lambda:InvokeFunction` scoped to the specific worker Lambda ARNs only |

No Lambda in the tooling account is ever granted direct mutating permissions against a target account — every call into a target account is read-only, and enforced twice (once by what the target role's policy allows, once by the tooling account never requesting anything else).

---

## 11. Error handling

| Failure mode | Handling |
|---|---|
| One function's data retrieval fails (e.g., a transient API error, or a resource deleted mid-scan) | Distributed Map's per-item `Catch` routes the failure to a "recorded failure" branch; that function's item is written with `analysisStatus: FAILED`, `errorReason`; the Map continues with all other items (spec FR-OPS-4) |
| AWS API throttling (`TooManyRequestsException`, `ThrottlingException`) | SDK-level retry with exponential backoff + jitter, plus Step Functions `Retry` block on each task state; Map state `MaxConcurrency` bounds parallel calls to stay under account API rate limits |
| `AssumeRole` itself fails (bad role ARN, wrong external ID, role deleted) | Systemic failure — Discovery Task fails fast, whole scan marked `FAILED` with a clear diagnostic (not a silent partial result), since no per-function work is even possible |
| High per-function failure rate (e.g., >50% of items fail) | Aggregate step flags the scan `PARTIAL` with a prominent warning rather than presenting it as a clean, trustworthy `COMPLETED` result; a configurable circuit-breaker threshold can abort the remaining Map items early to avoid burning quota on a likely-systemic problem |
| Bedrock unavailable/throttled | Narrative step falls back to templated text; never fails the function's analysis (§8) |
| Duplicate scan request for the same account+region while one is already running | Conditional write on the `ScanJob` PK/SK returns `409 Conflict` from the API layer instead of starting a second concurrent execution |
| Client polls a scan that doesn't exist / was deleted | `404` with the standard error envelope |
| Metric or config data larger than DynamoDB's 400KB item limit | Written to S3 instead, with only a pointer + summarized fields in the DynamoDB item (§6.2) |
| Step Functions execution itself crashes (state machine bug, unhandled exception) | Execution failure surfaces to `ScanJob.status = FAILED`; CloudWatch Alarm on `ExecutionsFailed` notifies operators; execution history retained for post-mortem |

---

## 12. Scalability

- **Fan-out**: Step Functions **Distributed Map** (not Standard Map) is used for the per-function pipeline — Standard Map is bounded by execution-history size and a 25,000-iteration practical ceiling that a large account's function count could approach; Distributed Map reads its iterator input from S3 and scales independently of those limits.
- **Bounded concurrency**: Distributed Map's `MaxConcurrency` is tuned per target account to stay comfortably under Lambda/CloudWatch/IAM API rate limits, rather than firing all functions' work at once.
- **Batched metrics**: `cloudwatch:GetMetricData` accepts up to 500 metric queries per call — the Metrics Fetcher batches multiple functions' metric requests together rather than issuing one call per function per metric.
- **On-demand DynamoDB capacity**: absorbs the bursty write pattern of a scan (near-zero writes most of the time, a burst of hundreds/thousands of item writes during a scan) without pre-provisioning or manual scaling.
- **API Gateway caching**: read endpoints for a completed scan (immutable once `COMPLETED`) are cache-friendly; a short TTL cache reduces DynamoDB read load for popular reports.
- **CloudFront**: serves the SPA and can front export downloads, reducing load on the API/S3 origin.
- **Reserved concurrency ceilings**: worker Lambdas carry a reserved/max concurrency setting so a very large scan cannot starve concurrency needed by unrelated Lambdas in the tooling account.
- **Meets NFR-PERF-1** (500 functions / 30 minutes): with, e.g., `MaxConcurrency` of 20–50 per scan and a ~5–10s per-function pipeline latency, 500 functions complete well inside the 30-minute target even with backoff overhead built in.

---

## 13. Extending to multiple AWS accounts and multiple regions

The design above already treats **account** and **region** as parameters of a single scan, not assumptions baked into the architecture — so this section is about *composition* on top of existing primitives, not a redesign.

1. **Account onboarding is already a first-class entity** (`ACCOUNT#<accountId>` item, §6.1) — extending to many accounts means the `POST /accounts` flow is used repeatedly (or in bulk via a CSV import in the UI), and the read-only role (§10.1) is deployed to each via a **CloudFormation StackSet** targeting an AWS Organizations OU, rather than one-off per-account setup.
2. **Region is already a scan parameter** — a "scan all regions for this account" request becomes a thin **parent orchestration** on top of the existing per-scan state machine: a new `campaignId`-scoped Step Functions workflow that, for each `(accountId, region)` pair in scope, starts one child execution of the *existing* scan state machine (Step Functions natively supports starting/waiting-on nested executions), and aggregates their `ScanJob` results by campaign.
3. **Cross-account/cross-region graph merge**: the per-scan graph (§5.1) already namespaces nodes by function ARN, which is globally unique across accounts and regions — a **Global Rollup** step run after all child scans in a campaign complete simply unions their node/edge sets (no ID collision handling needed beyond what ARNs already provide) into one campaign-level graph, stored under `GSI3` (§6.1).
4. **Data model headroom already exists**: `GSI2` (account scan history) and `GSI3` (campaign rollup) were included in §6.1 specifically so this extension adds new query patterns without any table redesign or backfill.
5. **API surface extension**: new endpoints (`POST /campaigns`, `GET /campaigns/{id}`, `GET /campaigns/{id}/graph`) sit alongside the existing `/scans/*` endpoints and reuse the same job-status/polling pattern from §3 — no change to the existing single-scan endpoints.
6. **Authorization boundary**: once multiple accounts are registered, API authorization must check that the calling user is entitled to the specific `accountId`/`campaignId` being requested (a Cognito group or custom claim mapping user → allowed account list) — this is the one genuinely new control needed, called out explicitly since §9's security model assumed a single-tenant user base.
7. **Cost/quota isolation**: per-account `MaxConcurrency` settings (§12) become per-account configuration rather than a single global value, so one very large or heavily-throttled account in a multi-account campaign can't degrade the scan speed of others running in parallel.

Net effect: multi-account/multi-region is additive (new campaign-orchestration layer, new GSIs already reserved, new auth check) rather than a rework of discovery, scoring, or the data model — because the single-scan design was already parameterized by account and region from the start.

---

## 14. Deployment model (for a later implementation phase)

Not implemented now, but the natural fit given every component chosen: **AWS CDK** (or SAM) defining the SPA hosting (S3+CloudFront), API Gateway + Lambdas, the Step Functions state machine (including Distributed Map), DynamoDB table + GSIs, S3 raw-payload bucket, Secrets Manager entries, and the target-account role as a separate exportable CloudFormation template/StackSet. Environment promotion (dev/stage/prod) follows standard CDK stage patterns; this is noted here only to confirm the architecture has a clean, standard IaC path — actual templates are out of scope until implementation is approved.

---

## 15. Open design questions

1. Exact `MaxConcurrency` defaults per API (Lambda, CloudWatch, IAM) — needs validation against real account rate-limit behavior, not just documented quotas.
2. Retention policy for scan history in DynamoDB/S3 (how long do old scans stay queryable before archival/deletion) — affects `DELETE /scans/{scanId}` and storage cost.
3. Whether campaign-level scans (§13) are needed in the first implementation phase or can genuinely wait, given the spec marked multi-account/region as out of scope for v1.
4. Which Bedrock model to pin for the Narrative Generator, and whether narrative generation should be per-function (higher cost, more targeted) or a single call summarizing the top-N riskiest functions (cheaper, less granular).
5. Whether CI/machine callers (IAM/SigV4 auth path) are needed at launch or are a fast-follow — affects whether the IAM authorizer path on API Gateway needs to ship in phase 1.
