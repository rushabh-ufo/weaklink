import { FunctionDetail } from '../models/function.model';
import { DependencyGraph, GraphEdge, GraphNode, GraphServiceType } from '../models/graph.model';
import { parseArnLocation } from './arn-location';

/**
 * Builds a small "AWS Service -> Lambda -> AWS Service" graph scoped to one
 * function's own discovered dependencies, for the mini graph embedded on its
 * detail page — derived entirely from the `FunctionDetail` already on the
 * page (no extra fetch, unlike the account-wide graph at
 * `GET /analysis/{analysisId}/graph`, which is a separate view).
 *
 * `FunctionDetail` doesn't carry its own account/region as separate fields,
 * so — same as the backend's own graph-building step — each node's
 * `accountId`/`region` is parsed from its own ARN (`utils/arn-location.ts`),
 * falling back to the analyzed function's own location for the few ARN
 * shapes that don't encode one at all (S3 bucket ARNs, notably).
 */
export function buildLocalGraph(detail: FunctionDetail): DependencyGraph {
  const selfLocation = parseArnLocation(detail.functionArn);
  const selfAccountId = selfLocation.accountId ?? '';
  const selfRegion = selfLocation.region ?? '';

  const selfNode: GraphNode = {
    id: detail.functionArn,
    type: 'LAMBDA',
    label: detail.functionName,
    accountId: selfAccountId,
    region: selfRegion,
    riskTier: detail.risk?.riskLevel,
  };

  const nodesById = new Map<string, GraphNode>([[selfNode.id, selfNode]]);
  const edges: GraphEdge[] = [];

  for (const dep of detail.dependencies) {
    if (!nodesById.has(dep.targetId)) {
      const isLambda = dep.targetType === 'LAMBDA';
      const location = parseArnLocation(dep.targetId);
      nodesById.set(dep.targetId, {
        id: dep.targetId,
        type: isLambda ? 'LAMBDA' : 'AWS_SERVICE',
        label: deriveLabel(dep.targetId),
        accountId: location.accountId ?? selfAccountId,
        region: location.region ?? selfRegion,
        ...(isLambda ? {} : { serviceType: dep.targetType as GraphServiceType }),
      });
    }
    edges.push(
      dep.direction === 'INBOUND_TRIGGER'
        ? { source: dep.targetId, target: detail.functionArn, direction: 'INBOUND_TRIGGER' }
        : { source: detail.functionArn, target: dep.targetId, direction: 'OUTBOUND_CALL' },
    );
  }

  return { analysisId: detail.analysisId, nodes: Array.from(nodesById.values()), edges };
}

/** ARN (or other structured id) -> a short, human-readable label — same rule the backend uses for the account-wide graph (see analysis-orchestrator.service.ts). */
function deriveLabel(targetId: string): string {
  const afterSlash = targetId.includes('/') ? targetId.slice(targetId.lastIndexOf('/') + 1) : targetId;
  return afterSlash.includes(':') ? afterSlash.slice(afterSlash.lastIndexOf(':') + 1) : afterSlash;
}
