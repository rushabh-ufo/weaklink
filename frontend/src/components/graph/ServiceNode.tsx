import { Handle, Position, type NodeProps, type Node } from '@xyflow/react';
import { GraphServiceType } from '../../models/graph.model';
import { serviceStyle } from '../../utils/graph-style';

export interface ServiceNodeData extends Record<string, unknown> {
  label: string;
  accountId: string;
  region: string;
  serviceType?: GraphServiceType;
}

export type ServiceFlowNode = Node<ServiceNodeData, 'service'>;

export function ServiceNode({ data, selected }: NodeProps<ServiceFlowNode>) {
  const style = serviceStyle(data.serviceType);

  return (
    <div
      className={`graph-node graph-node--service ${selected ? 'graph-node--selected' : ''}`}
      style={{ borderColor: style.color }}
      title={`${style.fullLabel} · ${data.accountId} · ${data.region}`}
    >
      <Handle type="target" position={Position.Left} />
      <span className="graph-node__icon graph-node__icon--service" style={{ background: style.color }} aria-hidden="true">
        {style.abbr}
      </span>
      <span className="graph-node__label">{data.label}</span>
      <Handle type="source" position={Position.Right} />
    </div>
  );
}
