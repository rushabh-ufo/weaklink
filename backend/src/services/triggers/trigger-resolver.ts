import { DependencyRecord } from '../../models/dependency.model';

/** One `lambda:InvokeFunction` grant extracted from a function's resource-based policy. */
export interface ResourcePolicyGrant {
  sid?: string;
  principalService?: string;
  sourceArn?: string;
  sourceAccount?: string;
  action?: string;
}

export interface TriggerResolverContext {
  functionArn: string;
  functionName: string;
  /** Pre-parsed once per function by the coordinator so resolvers never issue duplicate GetPolicy calls. */
  policyGrants: ResourcePolicyGrant[];
}

/**
 * A single AWS service's contribution to "what invokes this function".
 * Adding support for a new source service means writing one new class that
 * implements this interface and registering it in
 * `DependencyDiscoveryService`'s resolver list — no other code changes.
 */
export interface TriggerResolver {
  resolveTriggers(context: TriggerResolverContext): Promise<DependencyRecord[]>;
}
