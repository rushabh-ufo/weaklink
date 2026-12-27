import { SFNClient, DescribeStateMachineCommand } from '@aws-sdk/client-sfn';
import {
  ResilienceControlDetector,
  ResilienceControlFinding,
  ResilienceDetectionContext,
} from './resilience-control-detector';
import { logger } from '../../utils/logger';
import { targetEnvironmentCredentials } from '../../utils/target-environment-credentials';

/**
 * Detects whether a Step Functions state machine's own definition uses
 * `Retry`/`Catch` on any of its states, via `states:DescribeStateMachine` —
 * one finding per unique Step Functions dependency. Deliberately a format-
 * agnostic recursive search (any `Retry`/`Catch` key anywhere in the parsed
 * definition) rather than a strict Amazon States Language parser, so it
 * still works inside `Parallel`/`Map`/nested `Map` `ItemProcessor` branches
 * without needing to model every state type. A state machine that can't be
 * described (permissions, cross-account, deleted) is skipped entirely
 * rather than reported as missing.
 */
export class StepFunctionsControlsDetector implements ResilienceControlDetector {
  constructor(private readonly client: SFNClient = new SFNClient({ credentials: targetEnvironmentCredentials() })) {}

  async detect(context: ResilienceDetectionContext): Promise<ResilienceControlFinding[]> {
    const stateMachineArns = new Set(
      context.dependencies.filter((d) => d.targetType === 'STEP_FUNCTIONS').map((d) => d.targetId),
    );

    const findings: ResilienceControlFinding[] = [];
    for (const arn of stateMachineArns) {
      const finding = await this.detectOne(arn);
      if (finding) {
        findings.push(finding);
      }
    }
    return findings;
  }

  private async detectOne(arn: string): Promise<ResilienceControlFinding | undefined> {
    try {
      const response = await this.client.send(new DescribeStateMachineCommand({ stateMachineArn: arn }));
      const definition = response.definition ? (JSON.parse(response.definition) as unknown) : undefined;
      const implemented = definition !== undefined && this.containsRetryOrCatch(definition);
      return {
        category: 'STEP_FUNCTIONS_RETRY_CATCH',
        label: 'Step Functions state retry/catch configuration',
        scope: arn,
        implemented,
      };
    } catch (error) {
      logger.warn('Could not describe Step Functions state machine', {
        stateMachineArn: arn,
        error: error instanceof Error ? error.message : String(error),
      });
      return undefined;
    }
  }

  private containsRetryOrCatch(node: unknown): boolean {
    if (Array.isArray(node)) {
      return node.some((item) => this.containsRetryOrCatch(item));
    }
    if (node !== null && typeof node === 'object') {
      const record = node as Record<string, unknown>;
      if ('Retry' in record || 'Catch' in record) {
        return true;
      }
      return Object.values(record).some((value) => this.containsRetryOrCatch(value));
    }
    return false;
  }
}
