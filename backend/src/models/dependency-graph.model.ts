import { DependencyDirection, DependencyTargetType } from './dependency.model';
import { RiskTier } from './risk-result.model';

export type DependencyGraphNodeType = 'LAMBDA' | 'AWS_SERVICE';

export interface DependencyGraphNode {
  id: string;
  type: DependencyGraphNodeType;
  label: string;
  /**
   * The AWS account and region this node's resource lives in — always
   * present, so a multi-region (or, later, multi-account) graph never loses
   * track of where each node actually is. For a LAMBDA node representing an
   * analyzed function, this is exactly the region
   * `AnalysisOrchestratorService.runAnalysis` was iterating when it
   * discovered that function. For a dependency target node, it's parsed
   * from the target's own ARN when the ARN encodes one (most services do);
   * a handful of services (S3 bucket ARNs, for one) have no region/account
   * segment at all, in which case this falls back to the discovering
   * function's own account/region as the closest available approximation —
   * see `utils/arn-location.ts`.
   */
  accountId: string;
  region: string;
  /** Present only for a LAMBDA node whose function was successfully risk-scored. */
  riskTier?: RiskTier;
  /**
   * The specific AWS service (e.g. `S3`, `DYNAMODB`, `SQS`) for an
   * `AWS_SERVICE` node — lets a UI render a distinct node type per service
   * rather than one generic "AWS service" shape. Always present when
   * `type` is `AWS_SERVICE`, always absent when `type` is `LAMBDA` (a
   * function-to-function dependency is already fully described by `type`
   * alone, so it never needs its own `serviceType`).
   */
  serviceType?: DependencyTargetType;
}

export interface DependencyGraphEdge {
  source: string;
  target: string;
  direction: DependencyDirection;
}

/**
 * The account-wide dependency graph for one analysis — one node per
 * analyzed function plus one node per distinct dependency target, one edge
 * per discovered `DependencyRecord`, matching the shape in
 * docs/api-contract.md's `GET /analysis/{analysisId}/graph`. Built once, as
 * an aggregate step, after every function's dependencies (and, where
 * successful, risk tier) are known — see
 * `AnalysisOrchestratorService.buildDependencyGraph`.
 */
export interface DependencyGraph {
  analysisId: string;
  nodes: DependencyGraphNode[];
  edges: DependencyGraphEdge[];
}
