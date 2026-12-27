import { LambdaClient, GetFunctionEventInvokeConfigCommand } from '@aws-sdk/client-lambda';
import { DependencyRecord } from '../../models/dependency.model';
import { OutboundDependencyResolver, OutboundResolverContext } from './outbound-dependency-resolver';
import { classifyResourceArn, ClassifiedResource } from './arn-resource-classifier';
import { logger } from '../../utils/logger';
import { targetEnvironmentCredentials } from '../../utils/target-environment-credentials';

/**
 * Infers outbound dependencies from the function's own explicitly configured
 * invocation behavior: its dead-letter queue (already known from
 * `LambdaFunctionConfig.deadLetterConfig`) and its asynchronous-invoke
 * success/failure destinations (`lambda:GetFunctionEventInvokeConfig`). This
 * is the strongest non-runtime-trace evidence available — the developer
 * explicitly configured Lambda to call this resource on success or failure —
 * so records here start at HIGH confidence.
 */
export class EventInvokeConfigDependencyResolver implements OutboundDependencyResolver {
  constructor(private readonly client: LambdaClient = new LambdaClient({ credentials: targetEnvironmentCredentials() })) {}

  async resolveDependencies(context: OutboundResolverContext): Promise<DependencyRecord[]> {
    const records: DependencyRecord[] = [];

    if (context.deadLetterConfig?.targetArn) {
      const classification = classifyResourceArn(context.deadLetterConfig.targetArn);
      if (classification) {
        records.push(this.toRecord(classification, 'deadLetterConfig'));
      }
    }

    records.push(...(await this.resolveEventInvokeDestinations(context.functionArn)));

    return records;
  }

  private async resolveEventInvokeDestinations(functionArn: string): Promise<DependencyRecord[]> {
    try {
      const response = await this.client.send(
        new GetFunctionEventInvokeConfigCommand({ FunctionName: functionArn }),
      );
      const records: DependencyRecord[] = [];

      const onSuccess = response.DestinationConfig?.OnSuccess?.Destination;
      if (onSuccess) {
        const classification = classifyResourceArn(onSuccess);
        if (classification) {
          records.push(this.toRecord(classification, 'onSuccessDestination'));
        }
      }

      const onFailure = response.DestinationConfig?.OnFailure?.Destination;
      if (onFailure) {
        const classification = classifyResourceArn(onFailure);
        if (classification) {
          records.push(this.toRecord(classification, 'onFailureDestination'));
        }
      }

      return records;
    } catch (error) {
      if ((error as { name?: string })?.name === 'ResourceNotFoundException') {
        return []; // no event invoke config set — not an error
      }
      logger.warn('Failed to fetch event invoke config for function', {
        functionArn,
        error: error instanceof Error ? error.message : String(error),
      });
      return [];
    }
  }

  private toRecord(classification: ClassifiedResource, evidenceSource: string): DependencyRecord {
    return {
      targetType: classification.targetType,
      targetId: classification.normalizedArn,
      direction: 'OUTBOUND_CALL',
      confidence: 'HIGH',
      discoveryMethods: ['EVENT_INVOKE_CONFIG'],
      metadata: { evidenceSource },
    };
  }
}
