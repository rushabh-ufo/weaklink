# Weaklink — Product Requirements

**Design:** [DESIGN.md](DESIGN.md)

> **These are the original requirements, written before the build.** They
> describe Weaklink as a command-line batch tool. It became a self-hosted
> web application (an API, a dashboard and an asynchronous worker deployed
> into the owner's AWS account), so a few requirements read differently
> today:
>
> | Requirement | Today |
> |---|---|
> | FR-OPS-1: an on-demand CLI batch process | A REST API and dashboard that start asynchronous analysis jobs ([`api-contract.md`](../api-contract.md)) |
> | §1.4, A-3: one account and one region per run | One analysis can cover several regions of one account. Multi-account is still out of scope |
> | C-7: no hosted database or backend | Results are stored in a DynamoDB table in the deployer's own account |
> | FR-OUT-3 (JSON/HTML/CSV export), FR-GRAPH-2 (DOT export), §2.2 trend comparison | Not built yet. Results and the graph are available as JSON through the API and in the dashboard |
> | §3.6: rule-based recommendations | Produced by the AI risk-analysis layer with a deterministic template fallback ([`ai-risk-analysis.md`](../ai-risk-analysis.md)) |
>
> For what exists today, see [`../architecture.md`](../architecture.md).

---

## 1. Overview

### 1.1 Purpose

Weaklink is a tool that scans an AWS account/region, inventories all Lambda functions, maps each function's dependencies on other AWS services and functions, and produces a risk-scored report that tells engineering teams which functions are most operationally fragile — and why.

### 1.2 Problem statement

Lambda functions rarely fail in isolation. Their reliability is coupled to the services they read from, write to, invoke, or are invoked by (S3, DynamoDB, SQS, SNS, EventBridge, API Gateway, Step Functions, Kinesis, other Lambdas, etc.). Teams typically have no consolidated view of:

- which functions have many or "thin" (unprotected) dependencies,
- which functions lack resiliency controls (DLQ, retries, timeouts sized correctly, async decoupling),
- which functions are exhibiting operational stress (errors, throttles, elevated duration) tied to a specific dependency,
- and therefore, where to prioritize resiliency investment.

### 1.3 Goals

- Automatically discover Lambda functions and their configuration in a given AWS account and region.
- Automatically discover and classify each function's dependencies.
- Correlate configuration and dependency shape with observed CloudWatch behavior.
- Produce a deterministic, explainable risk score and risk tier (LOW / MEDIUM / HIGH / CRITICAL) per function.
- Produce human-readable, actionable recommendations per function.
- Produce a dependency graph (Lambda → AWS service / Lambda → Lambda) suitable for visualization.

### 1.4 Non-goals (for this phase)

- No automatic remediation (the tool does not modify AWS resources).
- No cross-account or cross-region aggregation in v1 (single account + single region per run, see §6).
- No cost analysis / cost optimization recommendations.
- No support for non-Lambda compute (ECS, EC2, Batch, etc.).
- No real-time/streaming analysis — this is a point-in-time (batch) analysis tool.
- No custom/user-defined risk model UI in v1 (weights are configurable via config file, not a GUI).

---

## 2. Users and use cases

### 2.1 Primary users

- **Platform/SRE engineers** — want an account-wide risk inventory to prioritize resiliency work.
- **Application developers** — want to understand why *their* function is flagged and what to fix.
- **Engineering managers / architects** — want a dependency graph and risk summary for planning and audits.

### 2.2 Primary use cases

1. Run an on-demand scan of an AWS account/region and get a risk report for all Lambda functions.
2. Drill into a single function to see its full dependency list, its risk score breakdown, and specific recommendations.
3. View a visual dependency graph to understand blast radius (e.g., "if DynamoDB table X is degraded, which functions are affected?").
4. Re-run the scan periodically (e.g., weekly, or in CI) and compare risk trends over time.
5. Export the report (JSON/CSV/HTML) for sharing with stakeholders or feeding into other tooling.

---

## 3. Functional requirements

Each requirement is numbered `FR-<area>-<n>` for traceability into acceptance criteria (§7).

### 3.1 Discovery

- **FR-DISC-1**: The system shall discover all Lambda functions in a specified AWS account and region using the Lambda `ListFunctions` API, with pagination handled transparently.
- **FR-DISC-2**: The system shall support scoping discovery by function name prefix, tag filter, or explicit function name/ARN list.
- **FR-DISC-3**: The system shall handle accounts with zero, one, or thousands of functions without failure (pagination, batching, rate-limit backoff).

### 3.2 Configuration retrieval

For every discovered function, the system shall fetch and record:

- **FR-CFG-1**: Runtime, handler, architecture (x86_64/arm64), and code size.
- **FR-CFG-2**: Memory allocation (MB) and configured timeout (seconds).
- **FR-CFG-3**: Environment variables (keys and values, with a mechanism to redact/mask values that look like secrets — see FR-SEC-1).
- **FR-CFG-4**: Reserved and provisioned concurrency configuration, including "no reserved concurrency set" as an explicit state.
- **FR-CFG-5**: Attached layers (ARNs and versions).
- **FR-CFG-6**: VPC configuration (subnets, security groups) or explicit "not in a VPC."
- **FR-CFG-7**: Dead-letter queue (DLQ) configuration (target SNS topic or SQS queue), or explicit "no DLQ configured."
- **FR-CFG-8**: Asynchronous invocation destinations (on success, on failure) for each of: on-success, on-failure, event source mapping (bisect/retry settings), if configured.
- **FR-CFG-9**: Function-level tags.
- **FR-CFG-10**: IAM execution role and its attached/inline policies.

### 3.3 Dependency discovery

- **FR-DEP-1**: The system shall discover **event source mappings** (e.g., SQS, Kinesis, DynamoDB Streams, MSK) and record source ARN, batch size, and error-handling configuration (max retry attempts, bisect-on-error, on-failure destination).
- **FR-DEP-2**: The system shall discover **synchronous/async trigger configurations** from other services that invoke the function (e.g., S3 bucket notifications, EventBridge rules, API Gateway routes, ALB, Step Functions state machines) via each service's own configuration APIs and/or Lambda resource-based policy (`GetPolicy`).
- **FR-DEP-3**: The system shall parse **environment variables** for values that match known AWS resource identifier patterns (ARNs, S3 bucket names, DynamoDB table names, queue URLs, table/stream names, other function names) and record them as candidate outbound dependencies, flagged as "inferred from environment variable" with a confidence level.
- **FR-DEP-4**: The system shall parse the function's **IAM execution role policies** (inline + attached managed policies) to identify AWS services and resource ARNs the function is *permitted* to access, recorded as candidate dependencies flagged as "inferred from IAM permissions" with a confidence level, distinct from *confirmed* runtime dependencies.
- **FR-DEP-5**: The system shall identify **Lambda-to-Lambda** dependencies where one function's code/config/IAM/event source references another function (e.g., invoke permissions, environment variable containing a function name/ARN, Step Functions task referencing a function).
- **FR-DEP-6**: The system shall support the following dependency target types at minimum: S3, DynamoDB, SQS, SNS, EventBridge (rules/buses), API Gateway (REST/HTTP), Step Functions, Kinesis (streams), other Lambda functions. The architecture shall allow additional target types to be added without redesign (see NFR-EXT-1).
- **FR-DEP-7**: Each discovered dependency shall record: target type, target identifier (ARN/name), direction (inbound trigger / outbound call), discovery method (event source mapping, resource policy, environment variable, IAM policy), and a confidence level (CONFIRMED / INFERRED).
- **FR-DEP-8**: The system shall de-duplicate dependencies discovered via multiple methods (e.g., an SQS queue seen both as an event source mapping and in an environment variable) into a single dependency record that lists all discovery methods.

### 3.4 Metrics retrieval

- **FR-MET-1**: For each function, the system shall fetch CloudWatch metrics: `Invocations`, `Errors`, `Throttles`, `Duration` (average, p50, p99, max), and `ConcurrentExecutions`, over a configurable lookback window (default: last 14 days).
- **FR-MET-2**: The system shall compute derived indicators: error rate (%), throttle rate (%), and duration-to-timeout ratio (avg/p99 duration ÷ configured timeout).
- **FR-MET-3**: The system shall handle functions with no invocations in the lookback window (zero-traffic) without error, and shall flag such functions distinctly (metrics-based risk factors are not applicable/are neutral).
- **FR-MET-4**: The system shall fetch DLQ/failure-destination queue depth or delivery metrics where obtainable, to indicate whether failures are actually being captured.

### 3.5 Risk scoring

- **FR-RISK-1**: The system shall compute a single numeric **Dependency Risk Score** per function from a documented, versioned formula combining at minimum:
  - number and type of dependencies (fan-out),
  - presence/absence of resiliency controls (DLQ, destinations, retry/backoff config on event sources, reserved concurrency),
  - VPC-attachment (increases cold-start/ENI risk when combined with sync dependencies),
  - observed error rate, throttle rate, and duration-to-timeout ratio,
  - dependency on synchronous, non-idempotent, or single-point-of-failure services (e.g., a single downstream Lambda call chain, a single RDS-backed dependency reachable only via IAM inference, etc.),
  - criticality signals such as being a target of API Gateway (user-facing) vs. internal async processing.
- **FR-RISK-2**: The scoring formula's inputs, weights, and thresholds shall be defined in a versioned, human-readable configuration (not hardcoded), so the model can be tuned without code changes.
- **FR-RISK-3**: The system shall classify each function into exactly one risk tier: **LOW, MEDIUM, HIGH, CRITICAL**, based on documented score thresholds.
- **FR-RISK-4**: The system shall produce a **factor-level breakdown** showing each contributing factor, its raw value, its weighted contribution to the score, and whether it pushed the function toward a higher or lower tier — sufficient to answer "why did this function get this rating?" in plain language.
- **FR-RISK-5**: Scoring shall be deterministic: re-running the analysis against unchanged AWS state and unchanged metrics shall yield an identical score and tier.

### 3.6 Recommendations

- **FR-REC-1**: For each function, the system shall generate a prioritized list of recommendations drawn from (at minimum): add/expand retries with exponential backoff, configure a DLQ or on-failure destination, introduce a fallback/degradation path, introduce a circuit breaker for a flaky synchronous dependency, decouple a synchronous call into an asynchronous flow (queue/event-driven), right-size timeout/memory, set reserved concurrency to prevent downstream overload or throttling starvation, reduce VPC exposure where not required.
- **FR-REC-2**: Each recommendation shall reference the specific risk factor(s) it addresses (traceable to §3.5's factor breakdown) rather than being generic boilerplate.
- **FR-REC-3**: Recommendations shall be ranked by expected risk-reduction impact (e.g., "addresses a CRITICAL factor" ranks above "addresses a LOW factor").

### 3.7 Dependency graph

- **FR-GRAPH-1**: The system shall produce a graph data structure with nodes (Lambda functions, AWS service dependency targets) and directed edges (invocation direction), including edge metadata (dependency type, discovery method, confidence).
- **FR-GRAPH-2**: The graph shall be exportable in at least one machine-readable format (e.g., JSON, DOT/Graphviz) suitable for external visualization tools.
- **FR-GRAPH-3**: The system shall provide (or export to) a human-viewable visual rendering of the graph, with risk tier reflected visually (e.g., color coding).
- **FR-GRAPH-4**: The graph view shall support filtering/highlighting by a single function to show its immediate dependency neighborhood (upstream triggers + downstream calls).

### 3.8 Reporting and output

- **FR-OUT-1**: The system shall produce a summary report across all analyzed functions (counts per risk tier, top N highest-risk functions, account-wide dependency-type distribution).
- **FR-OUT-2**: The system shall produce a per-function detail report containing: configuration snapshot, dependency list, metrics summary, risk score + breakdown, recommendations.
- **FR-OUT-3**: Reports shall be exportable in at least JSON (machine-readable) and one human-readable format (e.g., HTML or Markdown); CSV export of the summary table is required.
- **FR-OUT-4**: Every report shall record the AWS account ID, region, analysis timestamp, and metrics lookback window used, so results are reproducible and auditable.

### 3.9 Execution / operation

- **FR-OPS-1**: The system shall run as an on-demand, single-invocation batch process (CLI or equivalent) against a specified account/region/credentials/profile.
- **FR-OPS-2**: The system shall support read-only AWS credentials; it shall never require or use write/mutate permissions against the analyzed account.
- **FR-OPS-3**: The system shall log progress (functions discovered, functions processed, errors encountered) sufficient to monitor a long-running scan.
- **FR-OPS-4**: The system shall continue analyzing remaining functions if a single function's data retrieval fails (partial-failure isolation), and shall report which functions could not be fully analyzed and why.

---

## 4. Non-functional requirements

- **NFR-PERF-1**: The system shall analyze at least 500 functions in a single region within a target of 30 minutes under default AWS API rate limits, using concurrency/parallelism with respect for API throttling (backoff/retry on `TooManyRequestsException` etc.).
- **NFR-SCALE-1**: The system's discovery and analysis steps shall use paginated APIs correctly and shall not assume the full function list fits in a single API response.
- **NFR-REL-1**: A failure to retrieve one data type for one function (e.g., metrics unavailable) shall degrade that function's analysis (documented as reduced-confidence) rather than aborting the entire run.
- **NFR-SEC-1 (Environment variable redaction)**: Environment variable values whose keys match common secret-like patterns (e.g., `*_SECRET`, `*_TOKEN`, `*_PASSWORD`, `*_KEY`, `API_KEY`, etc.) shall be redacted/masked in all stored output and reports by default, with an explicit opt-in flag required to include raw values.
- **NFR-SEC-2**: The system shall require only read-only IAM permissions (e.g., `lambda:Get*`, `lambda:List*`, `cloudwatch:GetMetricData`, `cloudwatch:ListMetrics`, `iam:GetPolicy*`, `iam:ListAttachedRolePolicies`, `iam:GetRole`, `s3:GetBucketNotification`, `sqs:GetQueueAttributes`, `sns:GetTopicAttributes`, `events:ListRules`/`ListTargetsByRule`, `states:DescribeStateMachine`, `apigateway:GET`, `kinesis:DescribeStream*`, etc.). The exact minimal IAM policy shall be published with the tool.
- **NFR-SEC-3**: No AWS credentials shall be persisted by the tool beyond the lifetime of a single run (no credential caching to disk).
- **NFR-SEC-4**: All outbound calls shall be to AWS APIs only, using the standard AWS SDK credential chain; the tool shall not transmit account data to any third-party endpoint.
- **NFR-AUDIT-1**: Every risk score shall be traceable back to the specific raw configuration/metric values that produced it (no "black box" scoring).
- **NFR-CONFIG-1**: Risk scoring weights/thresholds, metrics lookback window, discovery scope, and redaction rules shall all be externally configurable (config file), not hardcoded.
- **NFR-EXT-1**: Adding a new dependency target type (e.g., RDS, ElastiCache, Secrets Manager) shall not require restructuring the discovery, scoring, or graph subsystems — the design shall isolate per-service discovery logic behind a consistent interface.
- **NFR-USABILITY-1**: Per-function risk explanations and recommendations shall be understandable by a developer without prior exposure to the tool's internal scoring formula (plain-language rendering, not just numeric weights).
- **NFR-COMPAT-1**: The system shall support Lambda functions across all currently-supported AWS runtimes and both x86_64 and arm64 architectures for the purposes of configuration/metrics/dependency analysis (the tool does not execute or introspect function code).
- **NFR-IDEMPOTENCY-1**: Running the analysis twice against unchanged AWS state shall produce identical output (see FR-RISK-5), enabling diffing between runs for trend tracking.
- **NFR-MAINT-1**: The AWS SDK calls, risk formula, and recommendation rules shall be maintained as versioned artifacts so historical reports can note which model version produced them.

---

## 5. Assumptions

- **A-1**: The operator has valid AWS credentials (IAM user/role, or federated/SSO session) with at least the read-only permissions in NFR-SEC-2 for the target account and region.
- **A-2**: CloudWatch metrics are enabled and available for the target functions at standard Lambda-provided granularity; no custom metrics/embedded metric format (EMF) parsing is required in v1.
- **A-3**: A single run targets a single AWS account and a single AWS region; multi-region/multi-account is achieved by running the tool multiple times (aggregation across runs is out of scope for v1, see §6).
- **A-4**: "Dependencies discovered from environment variables" is a heuristic (pattern/format matching against ARNs, URLs, and naming conventions) and will not achieve 100% precision — false positives/negatives are expected and acceptable if flagged with a confidence level (per FR-DEP-3/FR-DEP-7).
- **A-5**: "Dependencies inferred from IAM permissions" represent *potential* access, not confirmed runtime behavior; the tool does not execute or trace function code, so it cannot guarantee a function actually calls every service it is permitted to call.
- **A-6**: The account has a reasonable API rate-limit headroom (default AWS service quotas); the tool will self-throttle but does not assume elevated quotas.
- **A-7**: The initial default lookback window for metrics (14 days) is a reasonable default for identifying operational patterns; it is user-configurable per NFR-CONFIG-1.
- **A-8**: Functions using container image packaging are in scope for configuration/metrics/dependency analysis identically to zip-based functions; the tool does not inspect image contents.
- **A-9**: The risk scoring model is a heuristic decision-support tool, not a certified reliability audit; final risk judgments remain the responsibility of the engineering team.

---

## 6. Constraints

- **C-1**: The tool must only use AWS-provided APIs (Lambda, CloudWatch, IAM, S3, SQS, SNS, EventBridge, API Gateway, Step Functions, Kinesis, STS) — no reliance on third-party paid services for core functionality.
- **C-2**: The tool must operate with **read-only** permissions; it must never call mutating APIs against the analyzed account.
- **C-3**: The tool must respect AWS API rate limits and implement backoff/retry rather than assuming unlimited throughput.
- **C-4**: Analysis is **point-in-time**: the tool does not maintain a persistent live connection or streaming subscription to AWS events; each run is a discrete snapshot.
- **C-5**: v1 scope is limited to Lambda-centric dependency discovery — it is not a general-purpose AWS architecture-mapping tool (e.g., it will not map EC2-to-RDS or ECS-to-ElastiCache relationships unless reached via a Lambda dependency).
- **C-6**: Environment variable and IAM-based dependency discovery is necessarily heuristic (per A-4/A-5); the tool cannot achieve deterministic ground truth without code-level tracing, which is out of scope.
- **C-7**: Cross-run historical trend storage (if implemented) requires the operator to persist prior reports themselves in v1 — the tool does not assume or provide a hosted database/backend.
- **C-8**: The tool must run in environments where outbound access is limited to AWS API endpoints (e.g., must be usable from a locked-down CI runner or bastion with only AWS API egress).

---

## 7. Acceptance criteria

Acceptance is organized by the functional area it verifies (traceable to §3).

### 7.1 Discovery & configuration
- AC-1: Running the tool against a test account with N Lambda functions (including N > 50, to force pagination) returns exactly N functions with no duplicates or omissions.
- AC-2: For a function with a DLQ configured, a function with an on-failure destination configured, and a function with neither, the tool correctly reports each state distinctly (not defaulted/conflated).
- AC-3: For a function with reserved concurrency explicitly set to 0 (throttled off) vs. unset vs. a positive value, the tool reports each distinctly.
- AC-4: For a VPC-attached function and a non-VPC function, the tool correctly reports VPC configuration presence/absence and subnet/security group details when present.

### 7.2 Dependency discovery
- AC-5: For a function with an SQS event source mapping, the tool reports the queue as a CONFIRMED dependency with discovery method "event source mapping."
- AC-6: For a function invoked by an S3 bucket notification, an EventBridge rule, and an API Gateway route (three separate test functions), the tool correctly identifies each as an inbound trigger dependency of the correct type.
- AC-7: For a function whose environment variables contain a DynamoDB table name and whose IAM role grants `dynamodb:*` on that same table, the tool reports one de-duplicated dependency record listing both discovery methods, not two separate records.
- AC-8: For a function that invokes a second Lambda function (via IAM `lambda:InvokeFunction` permission + environment variable holding the target function name), the tool identifies the Lambda-to-Lambda dependency and represents it in the graph as a directed edge between the two function nodes.
- AC-9: For a function with no discoverable dependencies of any kind, the tool reports an empty dependency list without error.

### 7.3 Metrics
- AC-10: For a function with recent invocations, the tool reports Invocations, Errors, Throttles, Duration (avg/p50/p99/max), and ConcurrentExecutions values matching the CloudWatch console for the same window (verified by manual cross-check on at least 3 sample functions).
- AC-11: For a function with zero invocations in the lookback window, the tool completes analysis without error and flags metrics as "no traffic in window" rather than reporting misleading zero-rates as if they were healthy.

### 7.4 Risk scoring
- AC-12: Two functions with identical configuration/dependency shape and metrics receive identical risk scores and tiers.
- AC-13: A function with high fan-out (5+ dependencies), no DLQ, no retry configuration, elevated error rate, and synchronous VPC-bound dependencies is classified CRITICAL or HIGH (per configured thresholds), and a function with zero dependencies and healthy metrics is classified LOW — demonstrating the scoring spread is meaningful, not clustered.
- AC-14: For any scored function, the tool can produce a factor-level breakdown, and each listed factor traces to a specific raw value gathered in §3.2–§3.4 (no unexplained numeric contributions).
- AC-15: Re-running analysis against unchanged AWS state produces bit-for-bit identical scores and tiers (per NFR-IDEMPOTENCY-1).

### 7.5 Recommendations
- AC-16: A function lacking a DLQ receives a recommendation to add a DLQ/failure destination, explicitly linked to that missing-control factor.
- AC-17: A function with a synchronous call to another Lambda and no timeout/backoff configuration receives a recommendation addressing retries/circuit-breaking/decoupling, not a generic unrelated recommendation.
- AC-18: Recommendations for a CRITICAL function are ordered with the highest-impact item first, verified against the documented ranking rule in FR-REC-3.

### 7.6 Graph
- AC-19: The exported graph for a test account with known dependencies contains the correct set of nodes and directed edges, verified against a manually constructed expected graph for that test account.
- AC-20: Filtering the graph to a single function shows exactly its direct upstream and downstream neighbors, no more and no fewer.
- AC-21: Nodes in the visual rendering are color-coded by risk tier, and the color mapping matches the tier reported in the per-function report for the same run.

### 7.7 Output & operations
- AC-22: JSON, and at least one human-readable (HTML or Markdown) export, plus CSV summary export, are all produced from a single run and contain consistent data (no discrepancy between formats for the same run).
- AC-23: Every exported report includes account ID, region, timestamp, and metrics lookback window.
- AC-24: If one function's data retrieval fails mid-run (simulated, e.g., by revoking a specific permission), the run completes, reports that function as incomplete with a reason, and still produces full results for all other functions.
- AC-25: The tool operates successfully using only the minimal read-only IAM policy published per NFR-SEC-2 — a run using a role with exactly that policy (no more) succeeds with no permission errors.
- AC-26: Environment variables matching secret-like key patterns are redacted in all default-mode output; raw values appear only when the explicit opt-in flag is used, verified by inspecting output for a function with a variable named e.g. `DB_PASSWORD`.

---

## 8. Open questions (at the time of writing)

1. What are the exact default risk-scoring weights and tier thresholds, and how should changes to the scoring model be reviewed over time?
2. Should historical trend comparison (run-over-run diffing) be in v1 scope, or deferred? (Currently deferred per C-7/§1.4.)
3. What output format matters most for the intended audience — is an HTML report with embedded graph visualization sufficient, or is integration with an existing dashboard/BI tool required?
4. Is multi-region-in-one-run (not just multi-run) a near-term requirement, given many organizations run Lambda in 2+ regions?
5. What is the expected deployment model — local CLI, container image, scheduled Lambda-based self-analysis, or CI job? This affects packaging but not the functional scope above.
