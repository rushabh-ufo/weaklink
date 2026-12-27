import { Handle, Position, type NodeProps, type Node } from '@xyflow/react';
import { RiskTier } from '../../models/function.model';

const RISK_COLOR: Record<RiskTier, string> = {
  LOW: '#16a34a',
  MEDIUM: '#d97706',
  HIGH: '#ea580c',
  CRITICAL: '#dc2626',
};
const NO_RISK_COLOR = '#94a3b8';

export interface LambdaNodeData extends Record<string, unknown> {
  label: string;
  accountId: string;
  region: string;
  riskTier?: RiskTier;
}

export type LambdaFlowNode = Node<LambdaNodeData, 'lambda'>;

export function LambdaNode({ data, selected }: NodeProps<LambdaFlowNode>) {
  const color = data.riskTier ? RISK_COLOR[data.riskTier] : NO_RISK_COLOR;

  return (
    <div
      className={`graph-node graph-node--lambda ${selected ? 'graph-node--selected' : ''}`}
      style={{ borderColor: color }}
      title={`${data.accountId} · ${data.region}`}
    >
      <Handle type="target" position={Position.Left} />
      <span className="graph-node__icon" style={{ background: color }} aria-hidden="true">
        λ
      </span>
      <span className="graph-node__label">{data.label}</span>
      <span className="graph-node__tier" style={{ color }}>
        {data.riskTier ?? 'N/A'}
      </span>
      <Handle type="source" position={Position.Right} />
    </div>
  );
}
