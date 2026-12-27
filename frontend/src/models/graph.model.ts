import { RiskTier } from './function.model';

/**
 * Frontend-only model for GET /analysis/{analysisId}/graph.
 * Independently defined from the backend's models — see docs/api-contract.md.
 */
export type GraphServiceType =
  | 'S3'
  | 'DYNAMODB'
  | 'DYNAMODB_STREAMS'
  | 'SQS'
  | 'SNS'
  | 'EVENTBRIDGE'
  | 'API_GATEWAY'
  | 'STEP_FUNCTIONS'
  | 'KINESIS'
  | 'AMAZON_MQ'
  | 'MSK'
  | 'SECRETS_MANAGER'
  | 'SSM_PARAMETER'
  | 'OTHER';

export interface GraphNode {
  id: string;
  type: 'LAMBDA' | 'AWS_SERVICE';
  label: string;
  /** The AWS account and region this node's resource lives in — always present, even across a multi-region analysis. */
  accountId: string;
  region: string;
  riskTier?: RiskTier;
  /** Present only when `type` is `AWS_SERVICE` — which specific service this node represents. */
  serviceType?: GraphServiceType;
}

export interface GraphEdge {
  source: string;
  target: string;
  direction: 'INBOUND_TRIGGER' | 'OUTBOUND_CALL';
}

export interface DependencyGraph {
  analysisId: string;
  nodes: GraphNode[];
  edges: GraphEdge[];
}
