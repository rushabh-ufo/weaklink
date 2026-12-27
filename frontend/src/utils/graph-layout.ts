import { DependencyGraph, GraphEdge, GraphNode } from '../models/graph.model';
import { RiskTier } from '../models/function.model';
import { RISK_TIER_ORDER } from './format';

export type GraphColumn = 'left' | 'middle' | 'right';

export interface PositionedNode extends GraphNode {
  x: number;
  y: number;
  column: GraphColumn;
}

export interface FilteredGraph {
  nodes: GraphNode[];
  edges: GraphEdge[];
}

/**
 * Keeps only LAMBDA nodes matching the risk-level filter (an empty set means
 * "no filter — show everything"), plus any AWS_SERVICE node that still has
 * at least one edge to a visible Lambda — a service node with no remaining
 * connection would otherwise float disconnected, which is more confusing
 * than just hiding it. A FAILED function (no `riskTier`) never matches an
 * active filter, matching `FunctionsTable`'s same filtering rule.
 */
export function filterGraphByRiskLevel(graph: DependencyGraph, riskLevels: Set<RiskTier>): FilteredGraph {
  const byId = new Map(graph.nodes.map((n) => [n.id, n]));

  const visibleLambdaIds = new Set(
    graph.nodes
      .filter((n) => n.type === 'LAMBDA')
      .filter((n) => riskLevels.size === 0 || (n.riskTier !== undefined && riskLevels.has(n.riskTier)))
      .map((n) => n.id),
  );

  const visibleServiceIds = new Set<string>();
  for (const edge of graph.edges) {
    const source = byId.get(edge.source);
    const target = byId.get(edge.target);
    if (!source || !target) continue;
    if (source.type === 'AWS_SERVICE' && visibleLambdaIds.has(target.id)) visibleServiceIds.add(source.id);
    if (target.type === 'AWS_SERVICE' && visibleLambdaIds.has(source.id)) visibleServiceIds.add(target.id);
  }

  const visibleIds = new Set<string>([...visibleLambdaIds, ...visibleServiceIds]);
  const nodes = graph.nodes.filter((n) => visibleIds.has(n.id));
  const edges = graph.edges.filter((e) => visibleIds.has(e.source) && visibleIds.has(e.target));
  return { nodes, edges };
}

const COLUMN_X: Record<GraphColumn, number> = { left: 0, middle: 360, right: 720 };
const ROW_HEIGHT = 90;

/**
 * Lays nodes out in the three-column shape the dashboard describes —
 * "AWS Service -> Lambda -> AWS Service": every Lambda goes in the middle
 * column; each AWS_SERVICE node goes left or right depending on which role
 * dominates its edges (a source of `INBOUND_TRIGGER` edges — it triggers
 * Lambdas — leans left; a target of `OUTBOUND_CALL` edges — Lambdas call
 * into it — leans right). A service that does both (e.g. a table read via
 * streams by one function and written by another) is placed by whichever
 * role has more edges; ties go left. Rows within a column are evenly spaced;
 * the Lambda column is ordered by risk severity (most severe first) so the
 * riskiest functions are easy to scan, left/right columns alphabetically.
 */
export function layoutGraph(nodes: GraphNode[], edges: GraphEdge[]): PositionedNode[] {
  function serviceColumn(nodeId: string): 'left' | 'right' {
    let leftScore = 0;
    let rightScore = 0;
    for (const edge of edges) {
      if (edge.source === nodeId && edge.direction === 'INBOUND_TRIGGER') leftScore++;
      if (edge.target === nodeId && edge.direction === 'OUTBOUND_CALL') rightScore++;
    }
    return leftScore >= rightScore ? 'left' : 'right';
  }

  const columns: Record<GraphColumn, GraphNode[]> = { left: [], middle: [], right: [] };
  for (const node of nodes) {
    if (node.type === 'LAMBDA') {
      columns.middle.push(node);
    } else {
      columns[serviceColumn(node.id)].push(node);
    }
  }

  const byLabel = (a: GraphNode, b: GraphNode) => a.label.localeCompare(b.label);
  columns.left.sort(byLabel);
  columns.right.sort(byLabel);
  columns.middle.sort((a, b) => {
    const aWeight = a.riskTier ? RISK_TIER_ORDER.indexOf(a.riskTier) : -1;
    const bWeight = b.riskTier ? RISK_TIER_ORDER.indexOf(b.riskTier) : -1;
    return bWeight - aWeight || byLabel(a, b);
  });

  const positioned: PositionedNode[] = [];
  (Object.keys(columns) as GraphColumn[]).forEach((column) => {
    columns[column].forEach((node, index) => {
      positioned.push({ ...node, column, x: COLUMN_X[column], y: index * ROW_HEIGHT });
    });
  });
  return positioned;
}
