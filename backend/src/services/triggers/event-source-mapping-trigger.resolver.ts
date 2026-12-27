import {
  LambdaClient,
  paginateListEventSourceMappings,
  type EventSourceMappingConfiguration,
} from '@aws-sdk/client-lambda';
import { DependencyRecord, DependencyTargetType } from '../../models/dependency.model';
import { TriggerResolver, TriggerResolverContext } from './trigger-resolver';
import { logger } from '../../utils/logger';
import { targetEnvironmentCredentials } from '../../utils/target-environment-credentials';

const PAGE_SIZE = 50;

/**
 * Resolves triggers configured as Lambda event source mappings — the single
 * AWS API concept that covers SQS, Kinesis, DynamoDB Streams, Amazon MQ, and
 * MSK. The specific resource type is classified by parsing the event
 * source's ARN.
 */
export class EventSourceMappingTriggerResolver implements TriggerResolver {
  constructor(private readonly client: LambdaClient = new LambdaClient({ credentials: targetEnvironmentCredentials() })) {}

  async resolveTriggers(context: TriggerResolverContext): Promise<DependencyRecord[]> {
    const mappings = await this.listMappings(context.functionArn);
    return mappings
      .map((mapping) => this.toDependencyRecord(mapping))
      .filter((record): record is DependencyRecord => record !== undefined);
  }

  private async listMappings(functionArn: string): Promise<EventSourceMappingConfiguration[]> {
    const mappings: EventSourceMappingConfiguration[] = [];
    try {
      const pages = paginateListEventSourceMappings(
        { client: this.client, pageSize: PAGE_SIZE },
        { FunctionName: functionArn },
      );
      for await (const page of pages) {
        mappings.push(...(page.EventSourceMappings ?? []));
      }
    } catch (error) {
      logger.warn('Failed to list event source mappings for function', {
        functionArn,
        error: error instanceof Error ? error.message : String(error),
      });
    }
    return mappings;
  }

  private toDependencyRecord(mapping: EventSourceMappingConfiguration): DependencyRecord | undefined {
    const sourceArn = mapping.EventSourceArn;
    if (!sourceArn) {
      // e.g. self-managed Kafka, which has no EventSourceArn (uses SelfManagedEventSource instead) —
      // not yet supported by this resolver; add a branch here when that source type is needed.
      return undefined;
    }

    return {
      targetType: this.classifySourceType(sourceArn),
      targetId: sourceArn,
      direction: 'INBOUND_TRIGGER',
      confidence: 'HIGH',
      discoveryMethods: ['EVENT_SOURCE_MAPPING'],
      relationshipType: 'EVENT_SOURCE_MAPPING',
      metadata: this.buildMetadata(mapping),
    };
  }

  private classifySourceType(sourceArn: string): DependencyTargetType {
    if (sourceArn.includes(':sqs:')) return 'SQS';
    if (sourceArn.includes(':kinesis:')) return 'KINESIS';
    if (sourceArn.includes(':dynamodb:')) return 'DYNAMODB_STREAMS';
    if (sourceArn.includes(':mq:')) return 'AMAZON_MQ';
    if (sourceArn.includes(':kafka:')) return 'MSK';
    return 'OTHER';
  }

  private buildMetadata(mapping: EventSourceMappingConfiguration): Record<string, unknown> {
    const metadata: Record<string, unknown> = {};
    const set = (key: string, value: unknown): void => {
      if (value !== undefined && value !== null) {
        metadata[key] = value;
      }
    };

    set('uuid', mapping.UUID);
    set('state', mapping.State);
    set('batchSize', mapping.BatchSize);
    set('maximumBatchingWindowInSeconds', mapping.MaximumBatchingWindowInSeconds);
    set('startingPosition', mapping.StartingPosition);
    set('lastModified', mapping.LastModified?.toISOString());
    set('maximumRetryAttempts', mapping.MaximumRetryAttempts);
    set('parallelizationFactor', mapping.ParallelizationFactor);
    set('bisectBatchOnFunctionError', mapping.BisectBatchOnFunctionError);
    set('functionResponseTypes', mapping.FunctionResponseTypes);
    set('onFailureDestinationArn', mapping.DestinationConfig?.OnFailure?.Destination);
    set('topics', mapping.Topics);
    set('queues', mapping.Queues);

    return metadata;
  }
}
