import { LambdaFunctionConfig } from '../../models/lambda-function.model';
import { DependencyRecord } from '../../models/dependency.model';
import { ResilienceControlCategory } from '../../models/resilience.model';

export interface ResilienceDetectionContext {
  functionConfig: LambdaFunctionConfig;
  /** Both directions — a detector filters to whichever it needs (inbound triggers, outbound dependencies, or a specific target type). */
  dependencies: DependencyRecord[];
}

export interface ResilienceControlFinding {
  category: ResilienceControlCategory;
  label: string;
  scope: string;
  implemented: boolean;
  evidence?: Record<string, unknown>;
}

/**
 * One category (or a small family) of resilience control's detection logic.
 * Adding a new control means writing one new class that implements this
 * interface and registering it in `ResilienceAnalyzerService`'s constructor —
 * no other code changes.
 */
export interface ResilienceControlDetector {
  detect(context: ResilienceDetectionContext): Promise<ResilienceControlFinding[]>;
}

/**
 * DLQ, destinations, and async retry configuration only take effect for
 * asynchronous invocations — a function invoked *only* via API Gateway gets
 * its error signal directly from the synchronous HTTP response, so these
 * controls aren't applicable there. A function with no discovered inbound
 * trigger at all (unknown invocation pattern) defaults to "applies", since we
 * can't rule out an asynchronous invocation source.
 */
export function appliesToAsyncFailureHandling(dependencies: DependencyRecord[]): boolean {
  const inboundTriggers = dependencies.filter((d) => d.direction === 'INBOUND_TRIGGER');
  const onlySyncInbound =
    inboundTriggers.length > 0 && inboundTriggers.every((t) => t.relationshipType === 'API_INTEGRATION');
  return !onlySyncInbound;
}
