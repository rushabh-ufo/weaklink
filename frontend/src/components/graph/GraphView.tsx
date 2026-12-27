import { useCallback, useMemo, useState } from 'react';
import { ReactFlow, Background, Controls, MiniMap, type Node, type Edge, type NodeMouseHandler } from '@xyflow/react';
import '@xyflow/react/dist/style.css';
import { DependencyGraph } from '../../models/graph.model';
import { RiskTier } from '../../models/function.model';
import { filterGraphByRiskLevel, layoutGraph } from '../../utils/graph-layout';
import { LambdaNode, type LambdaFlowNode } from './LambdaNode';
import { ServiceNode, type ServiceFlowNode } from './ServiceNode';
import { RiskLevelFilter } from '../RiskLevelFilter';
import { formatCount } from '../../utils/format';

const NODE_TYPES = { lambda: LambdaNode, service: ServiceNode };

type FlowNode = LambdaFlowNode | ServiceFlowNode;

export function GraphView({
  graph,
  selectedFunctionArn,
  onSelectLambda,
  height = 640,
  showFilter = true,
  showMiniMap = true,
}: {
  graph: DependencyGraph;
  selectedFunctionArn?: string;
  onSelectLambda: (functionArn: string) => void;
  /** Canvas height in px — smaller for a graph embedded in a larger page (e.g. one function's local dependencies), full-size for the dedicated graph page. */
  height?: number;
  /** Hides the risk-level filter toolbar — appropriate for a small local graph where filtering adds little value. */
  showFilter?: boolean;
  showMiniMap?: boolean;
}) {
  const [riskLevels, setRiskLevels] = useState<Set<RiskTier>>(new Set());

  function toggleRiskLevel(tier: RiskTier) {
    setRiskLevels((prev) => {
      const next = new Set(prev);
      if (next.has(tier)) next.delete(tier);
      else next.add(tier);
      return next;
    });
  }

  const { nodes, edges } = useMemo(() => {
    const filtered = filterGraphByRiskLevel(graph, riskLevels);
    const positioned = layoutGraph(filtered.nodes, filtered.edges);

    const flowNodes: FlowNode[] = positioned.map((n) =>
      n.type === 'LAMBDA'
        ? {
            id: n.id,
            type: 'lambda',
            position: { x: n.x, y: n.y },
            data: { label: n.label, accountId: n.accountId, region: n.region, riskTier: n.riskTier },
            selected: n.id === selectedFunctionArn,
            draggable: false,
          }
        : {
            id: n.id,
            type: 'service',
            position: { x: n.x, y: n.y },
            data: { label: n.label, accountId: n.accountId, region: n.region, serviceType: n.serviceType },
            draggable: false,
          },
    );

    const flowEdges: Edge[] = filtered.edges.map((e, index) => ({
      id: `${e.source}->${e.target}-${index}`,
      source: e.source,
      target: e.target,
      animated: e.direction === 'INBOUND_TRIGGER',
      style: { stroke: '#94a3b8' },
    }));

    return { nodes: flowNodes as Node[], edges: flowEdges };
  }, [graph, riskLevels, selectedFunctionArn]);

  const handleNodeClick: NodeMouseHandler = useCallback(
    (_event, node) => {
      if (node.type === 'lambda') onSelectLambda(node.id);
    },
    [onSelectLambda],
  );

  return (
    <div className="graph-view">
      <div className="graph-view__toolbar">
        {showFilter && <RiskLevelFilter selected={riskLevels} onToggle={toggleRiskLevel} />}
        <span className="graph-view__count">
          {formatCount(nodes.length)} nodes, {formatCount(edges.length)} edges
        </span>
      </div>
      <div className="graph-view__canvas" style={{ height }}>
        <ReactFlow
          nodes={nodes}
          edges={edges}
          nodeTypes={NODE_TYPES}
          onNodeClick={handleNodeClick}
          fitView
          nodesConnectable={false}
          proOptions={{ hideAttribution: true }}
        >
          <Background />
          <Controls showInteractive={false} />
          {showMiniMap && <MiniMap pannable zoomable />}
        </ReactFlow>
      </div>
    </div>
  );
}
