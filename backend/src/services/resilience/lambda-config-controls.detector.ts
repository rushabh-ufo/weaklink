import {
  ResilienceControlDetector,
  ResilienceControlFinding,
  ResilienceDetectionContext,
  appliesToAsyncFailureHandling,
} from './resilience-control-detector';

/**
 * Detects controls readable directly from the function's own configuration —
 * no AWS calls needed.
 */
export class LambdaConfigControlsDetector implements ResilienceControlDetector {
  async detect(context: ResilienceDetectionContext): Promise<ResilienceControlFinding[]> {
    const { functionConfig } = context;
    const findings: ResilienceControlFinding[] = [];

    if (appliesToAsyncFailureHandling(context.dependencies)) {
      const targetArn = functionConfig.deadLetterConfig?.targetArn;
      findings.push({
        category: 'LAMBDA_DLQ',
        label: 'Dead-letter queue',
        scope: functionConfig.functionArn,
        implemented: targetArn !== undefined,
        evidence: targetArn ? { targetArn } : undefined,
      });
    }

    const reservedConcurrency = functionConfig.reservedConcurrency;
    findings.push({
      category: 'RESERVED_CONCURRENCY',
      label: 'Reserved concurrency',
      scope: functionConfig.functionArn,
      // A value of exactly 0 throttles the function entirely — the opposite of resilience.
      implemented: typeof reservedConcurrency === 'number' && reservedConcurrency > 0,
      evidence: reservedConcurrency !== undefined ? { reservedConcurrency } : undefined,
    });

    return findings;
  }
}
