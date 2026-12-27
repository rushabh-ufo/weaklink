export type ResilienceControlCategory =
  | 'LAMBDA_DLQ'
  | 'LAMBDA_DESTINATION_ON_SUCCESS'
  | 'LAMBDA_DESTINATION_ON_FAILURE'
  | 'LAMBDA_ASYNC_RETRY_CONFIG'
  | 'RESERVED_CONCURRENCY'
  | 'EVENT_SOURCE_MAPPING_RETRY_CONFIG'
  | 'SQS_REDRIVE_POLICY'
  | 'EVENTBRIDGE_RETRY_POLICY'
  | 'STEP_FUNCTIONS_RETRY_CATCH';

export interface ResilienceControl {
  category: ResilienceControlCategory;
  /** Human-readable name, safe to render directly. */
  label: string;
  /** What this specific finding is about — the function's own ARN, or a specific dependency's ARN. */
  scope: string;
  /** Supporting detail (e.g. maxReceiveCount, retry attempts, destination ARN). Omitted when there's nothing to show. */
  evidence?: Record<string, unknown>;
}

export interface ResilienceAssessment {
  functionArn: string;
  implementedControls: ResilienceControl[];
  missingControls: ResilienceControl[];
}
