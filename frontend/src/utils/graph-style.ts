import { GraphServiceType } from '../models/graph.model';

export interface ServiceStyle {
  /** Short text shown inside the node. */
  abbr: string;
  color: string;
  fullLabel: string;
}

const DEFAULT_STYLE: ServiceStyle = { abbr: '?', color: '#64748b', fullLabel: 'AWS service' };

/** One entry per `GraphServiceType`; the 7 services the dashboard calls out explicitly each get a distinct color, everything else falls back to a shared neutral style. */
const SERVICE_STYLES: Record<GraphServiceType, ServiceStyle> = {
  S3: { abbr: 'S3', color: '#0ea5e9', fullLabel: 'Amazon S3' },
  DYNAMODB: { abbr: 'DDB', color: '#4338ca', fullLabel: 'Amazon DynamoDB' },
  SQS: { abbr: 'SQS', color: '#7e22ce', fullLabel: 'Amazon SQS' },
  SNS: { abbr: 'SNS', color: '#db2777', fullLabel: 'Amazon SNS' },
  EVENTBRIDGE: { abbr: 'EB', color: '#0f766e', fullLabel: 'Amazon EventBridge' },
  API_GATEWAY: { abbr: 'APIGW', color: '#0891b2', fullLabel: 'Amazon API Gateway' },
  STEP_FUNCTIONS: { abbr: 'SFN', color: '#854d0e', fullLabel: 'AWS Step Functions' },
  DYNAMODB_STREAMS: { abbr: 'DDB', color: '#4338ca', fullLabel: 'DynamoDB Streams' },
  KINESIS: { ...DEFAULT_STYLE, abbr: 'KDS', fullLabel: 'Amazon Kinesis' },
  AMAZON_MQ: { ...DEFAULT_STYLE, abbr: 'MQ', fullLabel: 'Amazon MQ' },
  MSK: { ...DEFAULT_STYLE, abbr: 'MSK', fullLabel: 'Amazon MSK' },
  SECRETS_MANAGER: { ...DEFAULT_STYLE, abbr: 'SM', fullLabel: 'Secrets Manager' },
  SSM_PARAMETER: { ...DEFAULT_STYLE, abbr: 'SSM', fullLabel: 'SSM Parameter Store' },
  OTHER: DEFAULT_STYLE,
};

export function serviceStyle(type: GraphServiceType | undefined): ServiceStyle {
  return (type && SERVICE_STYLES[type]) || DEFAULT_STYLE;
}
