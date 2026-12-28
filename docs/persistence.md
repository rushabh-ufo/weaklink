# DynamoDB persistence — design & implementation

Full design: [`design/DESIGN.md`](design/DESIGN.md) §6.1 ("DynamoDB — single table,
on-demand capacity"). Related references:
[`analysis-orchestration.md`](analysis-orchestration.md) (what writes this
data), [`api-contract.md`](api-contract.md) (what reads it, over HTTP).

**Status:** implemented — `AnalysisRepository`
(`backend/src/repositories/analysis.repository.ts`); comprehensive unit
tests in `backend/tests/unit/repositories/analysis.repository.test.ts`
(including an explicit assertion that every operation is a `GetItem`,
`PutItem`, or `Query` — never a `Scan`). The four read handlers
(`get-functions`, `get-function-details`, `get-risks`,
`get-dependency-graph`) and `list-analyses` are wired to it.

## What's stored

One DynamoDB table (`AnalysisTable`, on-demand capacity, point-in-time
recovery enabled), three item shapes:

| Item | Model | Written by |
|---|---|---|
| Analysis execution | `AnalysisJob` (`models/analysis.model.ts`) | `start-analysis` handler (creates, `PENDING`); `AnalysisOrchestratorService` (`RUNNING` → final status) |
| Per-function analysis | `FunctionAnalysisResult` (`models/analysis.model.ts`) — Lambda metadata (`config`), dependency relationships (`dependencies`), the function's own metrics summary (`metrics`), its dependencies' health metrics (`dependencyHealth`), the deterministic risk score (`risk`), and AI recommendations (`aiAnalysis`), all in one item | `AnalysisOrchestratorService`, once per function |
| Dependency graph | `DependencyGraph` (`models/dependency-graph.model.ts`) | `AnalysisOrchestratorService`, once per analysis |

`FunctionAnalysisResult` is deliberately one item per function rather than
split across five — every field above is always read together (a "function
detail" view needs all of it at once), so co-locating them means that view
is a single `GetItem` instead of five. The one field this item does *not*
carry is a deterministic, rule-based recommendation — `RecommendationService`
is still unimplemented (see [`architecture.md`](architecture.md)); AI
recommendations already cover that need (`aiAnalysis.recommendations`, see
[`ai-risk-analysis.md`](ai-risk-analysis.md)).

## Keys

```
pk                    sk                        Item
────────────────────────────────────────────────────────────────
ACCOUNT#<accountId>   SCAN#<analysisId>         AnalysisJob
SCAN#<analysisId>     FUNCTION#<functionArn>    FunctionAnalysisResult
SCAN#<analysisId>     GRAPH                     DependencyGraph
```

Plus one GSI, populated only on the `AnalysisJob` item:

```
GSI2 (ACCOUNT_HISTORY_INDEX)
gsi2pk                gsi2sk
────────────────────────────────────────────────────
ACCOUNT#<accountId>   SCAN#<createdAt>#<analysisId>
```

Note there's no `REGION#<region>` segment in either key: `AnalysisJob.regions`
is a list (an analysis can cover several regions in one run — see
[`analysis-orchestration.md`](analysis-orchestration.md)'s multi-region
loop), so region can't scope the job's own identity the way a single fixed
value could. A `FunctionAnalysisResult`'s own `functionArn` already encodes
exactly which region that function was discovered in, and needs no key
change at all — `SCAN#<analysisId>` already partitions every function
result (from every region a job covered) together, which is exactly the
access pattern `getFunctionAnalysisResults`/`getRiskSummaries` need.

`createdAt` is ISO 8601, which sorts lexicographically in chronological
order — so `gsi2sk` order *is* time order, with no numeric padding or
separate epoch field needed. The `analysisId` suffix only exists to
guarantee a unique sort key if two scans somehow start in the same
millisecond; it plays no role in the ordering itself.

`GSI1` is declared on the table (`gsi1pk`/`gsi1sk`) but not yet used by any
code — reserved for a future "top-N riskiest functions across a scan" view
(design/DESIGN.md §6.1: `gsi1pk=SCAN#<scanId>`, `gsi1sk=TIER#<tier>#SCORE#<score>`),
a different access pattern from any of the four below. Not built until
something actually needs it.

## Access patterns

Every method below is exactly one `GetItem` or one `Query` against a fully
specified key (partition key, or partition key + sort-key prefix) — never a
`Scan`.

| Access pattern | Method | Operation |
|---|---|---|
| List analyses | `listAnalysisJobs(accountId, {limit, cursor})` | `Query` on GSI2, `pk=ACCOUNT#..`, `ScanIndexForward: false` (newest first), `Limit` (default 25) + `ExclusiveStartKey` from `cursor` — bounded and paginated, never an unbounded read of the whole partition |
| Get latest analysis | `getLatestAnalysisJob(accountId)` | Same GSI2 `Query`, `Limit: 1` |
| Get one analysis by id | `getAnalysisJob(accountId, analysisId)` | `GetItem` on the base table — O(1), no index needed |
| Get all Lambda risks | `getRiskSummaries(analysisId)` | `Query` on the base table, `pk=SCAN#<analysisId>`, `sk begins_with FUNCTION#`, with a `ProjectionExpression` limited to `functionArn`/`functionName`/`risk.overallRiskScore`/`risk.riskLevel` — reads and returns only what the summary view needs, not each function's full config/dependencies/AI analysis |
| Retrieve individual Lambda details | `getFunctionAnalysisResult(analysisId, functionArn)` | `GetItem` on the base table, `pk=SCAN#<analysisId>`, `sk=FUNCTION#<functionArn>` — O(1), never a `Query` over every function just to find one |
| (supporting) every function's full result | `getFunctionAnalysisResults(analysisId)` | `Query` on the base table, same key as above, no projection — backs `get-functions` (list view) and the orchestrator's own aggregation |
| Get the dependency graph | `getDependencyGraph(analysisId)` | `GetItem`, `pk=SCAN#<analysisId>`, `sk=GRAPH` |

### Why a separate GSI2 instead of sorting the base table's own items

The base table's `AnalysisJob` sort key (`SCAN#<analysisId>`) is a random
UUID — necessary so `getAnalysisJob` can fetch one specific job in O(1)
without knowing when it ran, but useless for ordering. "List, newest first"
and "get latest" both need a key that sorts by time. Rather than change the
base table's sort key (which would break the O(1) by-id lookup) or read
every job in the partition and sort client-side (correct, but wasteful once
an account has accumulated many scans), GSI2 carries a *second*, time-ordered
key for the exact same items — the standard DynamoDB pattern for "one item,
two access patterns with different orderings." `putAnalysisJob` writes both
keys on every write; nothing else needs to know GSI2 exists.

### Why a `ProjectionExpression` for risk summaries

`getRiskSummaries` and `getFunctionAnalysisResults` query the identical
key range (every `FUNCTION#` item under one analysis) — the only difference
is that the risk-summary read declares a `ProjectionExpression`, so DynamoDB
returns only the four fields that view needs instead of each item's full
`config`/`dependencies`/`metrics`/`dependencyHealth`/`aiAnalysis`. For an
analysis with many functions, that's meaningfully less data read and
transferred for a view that's just a sortable list of scores.

## Pagination

`listAnalysisJobs` returns `{ items, nextCursor? }`
(`Page<T>` in `analysis.repository.ts`). `nextCursor` — present only when
more results exist — is `LastEvaluatedKey`, JSON-stringified and
base64url-encoded so it's an opaque, URL-safe token to a caller; passing it
back as `cursor` becomes `ExclusiveStartKey` on the next call. An
invalid/tampered cursor is treated as "start from the beginning" rather than
throwing. `GET /analysis?...&limit=&cursor=` passes both through directly.

## What's deliberately not modeled as separate items

The request to store "Lambda metadata, dependency relationships, metrics
summaries, risk scores, AI recommendations" is satisfied by
`FunctionAnalysisResult`'s fields (`config`, `dependencies`, `metrics` +
`dependencyHealth`, `risk`, `aiAnalysis`) rather than five separate item
types per function. Splitting them would multiply writes per function for no
access-pattern benefit — nothing in this system ever needs "just this
function's dependencies" independent of the rest of its analysis — and it's
the opposite of single-table design's guiding principle: data that is always
read together should be stored together.
