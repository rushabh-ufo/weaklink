import {
  ResilienceControlDetector,
  ResilienceControlFinding,
  ResilienceDetectionContext,
} from './resilience-control-detector';

/**
 * Reads the retry configuration event source mapping triggers already carry
 * in their metadata (`EventSourceMappingTriggerResolver`) — no additional AWS
 * call needed. One finding per event source mapping that reports a
 * `maximumRetryAttempts` value; mappings the discovery step couldn't
 * determine this for are skipped rather than guessed at.
 */
export class EventSourceMappingControlsDetector implements ResilienceControlDetector {
  async detect(context: ResilienceDetectionContext): Promise<ResilienceControlFinding[]> {
    const esmTriggers = context.dependencies.filter(
      (d) => d.direction === 'INBOUND_TRIGGER' && d.relationshipType === 'EVENT_SOURCE_MAPPING',
    );

    const findings: ResilienceControlFinding[] = [];
    for (const trigger of esmTriggers) {
      const maximumRetryAttempts = trigger.metadata?.maximumRetryAttempts;
      if (typeof maximumRetryAttempts !== 'number') {
        continue;
      }
      // -1 means "retry until the record expires in the source" (Kinesis/DynamoDB Streams) — a real, strong retry policy.
      const implemented = maximumRetryAttempts === -1 || maximumRetryAttempts > 0;
      findings.push({
        category: 'EVENT_SOURCE_MAPPING_RETRY_CONFIG',
        label: 'Event source mapping retry configuration',
        scope: trigger.targetId,
        implemented,
        evidence: { maximumRetryAttempts },
      });
    }
    return findings;
  }
}
