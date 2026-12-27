import { DependencyRecord } from '../../models/dependency.model';
import { DeadLetterConfig, LambdaPackageType } from '../../models/lambda-function.model';

export interface OutboundResolverContext {
  functionArn: string;
  functionName: string;
  executionRoleArn: string;
  /**
   * NOTE: this may already have secret-like values redacted (see
   * `src/utils/env-redaction.ts`). Redaction preserves ARN-shaped values
   * specifically so resource references (e.g. a Secrets Manager ARN held in
   * a var like `DB_CREDENTIALS_SECRET_ARN`) stay detectable — but a bare
   * secret value redacted for a non-ARN variable will not be scannable here.
   */
  environmentVariables: Record<string, string>;
  deadLetterConfig?: DeadLetterConfig;
  /** Deployment package size, used by the optional source-code resolver to enforce its size limit before downloading. */
  codeSizeBytes: number;
  /** Container image functions have no downloadable zip package; the source-code resolver skips them. */
  packageType: LambdaPackageType;
}

/**
 * One evidence source's contribution to "what this function calls".
 * Adding a new evidence source means writing one new class that implements
 * this interface and registering it in `DependencyDiscoveryService`'s
 * outbound resolver list — no other code changes.
 */
export interface OutboundDependencyResolver {
  resolveDependencies(context: OutboundResolverContext): Promise<DependencyRecord[]>;
}
