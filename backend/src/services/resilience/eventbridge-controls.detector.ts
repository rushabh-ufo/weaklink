import {
  ResilienceControlDetector,
  ResilienceControlFinding,
  ResilienceDetectionContext,
} from './resilience-control-detector';

interface EventBridgeRetryPolicyMetadata {
  MaximumRetryAttempts?: number;
}

/**
 * Reads the retry policy EventBridge rule-target triggers already carry in
 * their metadata (`EventBridgeTriggerResolver`) — no additional AWS call
 * needed. EventBridge's own platform default (no explicit policy) is a
 * generous 185 retries over 24 hours, so the absence of an explicit policy
 * is treated as "implemented via default", not a gap — only an explicit
 * `MaximumRetryAttempts: 0` counts as disabled.
 */
export class EventBridgeControlsDetector implements ResilienceControlDetector {
  async detect(context: ResilienceDetectionContext): Promise<ResilienceControlFinding[]> {
    const ruleTargets = context.dependencies.filter(
      (d) => d.direction === 'INBOUND_TRIGGER' && d.relationshipType === 'RULE_TARGET',
    );

    return ruleTargets.map((trigger) => {
      const retryPolicy = trigger.metadata?.retryPolicy as EventBridgeRetryPolicyMetadata | undefined;
      const explicitlyDisabled = retryPolicy?.MaximumRetryAttempts === 0;
      return {
        category: 'EVENTBRIDGE_RETRY_POLICY',
        label: 'EventBridge target retry policy',
        scope: trigger.targetId,
        implemented: !explicitlyDisabled,
        evidence: retryPolicy
          ? { maximumRetryAttempts: retryPolicy.MaximumRetryAttempts }
          : { maximumRetryAttempts: 'default (185 retries over 24h)' },
      };
    });
  }
}
