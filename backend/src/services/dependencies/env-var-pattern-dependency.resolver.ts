import { DependencyRecord } from '../../models/dependency.model';
import { OutboundDependencyResolver, OutboundResolverContext } from './outbound-dependency-resolver';
import { classifyResourceReference } from './arn-resource-classifier';

/**
 * Infers outbound dependencies by pattern-matching environment variable
 * *values* against ARNs and a small set of unambiguous resource URL formats
 * (spec FR-DEP-3). A match here means a specific resource is referenced in
 * configuration — stronger evidence than a bare IAM permission, but still not
 * proof the function actually calls it (the variable could be unused, stale,
 * or read only conditionally), so records start at MEDIUM confidence.
 *
 * Deliberately does not attempt to guess bare resource names (a plain string
 * with no ARN/URL wrapper) — that heuristic is too imprecise to assert with
 * any useful confidence.
 */
export class EnvVarPatternDependencyResolver implements OutboundDependencyResolver {
  async resolveDependencies(context: OutboundResolverContext): Promise<DependencyRecord[]> {
    const records: DependencyRecord[] = [];

    for (const [key, value] of Object.entries(context.environmentVariables)) {
      if (!value) {
        continue;
      }
      const classification = classifyResourceReference(value);
      if (!classification) {
        continue;
      }
      records.push({
        targetType: classification.targetType,
        targetId: classification.normalizedArn,
        direction: 'OUTBOUND_CALL',
        confidence: 'MEDIUM',
        discoveryMethods: ['ENV_VAR_PATTERN'],
        metadata: { environmentVariableKey: key, matchType: classification.matchType },
      });
    }

    return records;
  }
}
