import { SQSClient, GetQueueAttributesCommand } from '@aws-sdk/client-sqs';
import {
  ResilienceControlDetector,
  ResilienceControlFinding,
  ResilienceDetectionContext,
} from './resilience-control-detector';
import { logger } from '../../utils/logger';
import { targetEnvironmentCredentials } from '../../utils/target-environment-credentials';

const QUEUE_ARN_PATTERN = /^arn:aws:sqs:([^:]+):(\d+):(.+)$/;

/**
 * Detects an SQS queue's own redrive policy (its dead-letter queue, distinct
 * from the *Lambda function's* DLQ) via `sqs:GetQueueAttributes` — one
 * finding per unique SQS dependency (inbound trigger or outbound call).
 * A queue that can't be checked (permissions, cross-account, already
 * deleted) is skipped entirely rather than reported as missing.
 */
export class SqsControlsDetector implements ResilienceControlDetector {
  constructor(private readonly client: SQSClient = new SQSClient({ credentials: targetEnvironmentCredentials() })) {}

  async detect(context: ResilienceDetectionContext): Promise<ResilienceControlFinding[]> {
    const queueArns = new Set(context.dependencies.filter((d) => d.targetType === 'SQS').map((d) => d.targetId));

    const findings: ResilienceControlFinding[] = [];
    for (const arn of queueArns) {
      const finding = await this.detectOne(arn);
      if (finding) {
        findings.push(finding);
      }
    }
    return findings;
  }

  private async detectOne(arn: string): Promise<ResilienceControlFinding | undefined> {
    const queueUrl = this.arnToQueueUrl(arn);
    if (!queueUrl) {
      return undefined;
    }

    try {
      const response = await this.client.send(
        new GetQueueAttributesCommand({ QueueUrl: queueUrl, AttributeNames: ['RedrivePolicy'] }),
      );
      const raw = response.Attributes?.RedrivePolicy;
      return {
        category: 'SQS_REDRIVE_POLICY',
        label: 'SQS redrive policy',
        scope: arn,
        implemented: raw !== undefined,
        evidence: raw ? this.parseRedrivePolicy(raw) : undefined,
      };
    } catch (error) {
      logger.warn('Could not check SQS redrive policy', {
        queueArn: arn,
        error: error instanceof Error ? error.message : String(error),
      });
      return undefined;
    }
  }

  private arnToQueueUrl(arn: string): string | undefined {
    const match = arn.match(QUEUE_ARN_PATTERN);
    if (!match) {
      return undefined;
    }
    const [, region, account, name] = match;
    return `https://sqs.${region}.amazonaws.com/${account}/${name}`;
  }

  private parseRedrivePolicy(raw: string): Record<string, unknown> {
    try {
      return JSON.parse(raw) as Record<string, unknown>;
    } catch {
      return { raw };
    }
  }
}
