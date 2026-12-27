import { fromTemporaryCredentials } from '@aws-sdk/credential-providers';
import type { AwsCredentialIdentityProvider } from '@aws-sdk/types';
import { loadConfig } from '../config/application-config';

let cachedProvider: AwsCredentialIdentityProvider | undefined;
let cachedRoleArn: string | undefined;

/**
 * Credentials for every AWS SDK call that *inspects the account being
 * analyzed* (Lambda discovery, dependency/trigger resolution, CloudWatch
 * metrics, resilience-control detection) — deliberately separate from the
 * calling Lambda's own execution-role credentials, which are used only for
 * this application's own concerns (DynamoDB persistence, invoking its own
 * worker function, Bedrock). See docs/infrastructure.md for the full
 * rationale and `template.yaml`'s `TargetEnvironmentInspectionRole`.
 *
 * `ApplicationConfig.targetEnvironmentRoleArn` (env `TARGET_ENVIRONMENT_ROLE_ARN`)
 * configures the role to assume via `sts:AssumeRole`; when unset (local `sam
 * local`, unit tests, or a stage that hasn't wired the role), this returns
 * `undefined` and every caller falls back to the default credential
 * provider chain — the same "explainable without extra config" pattern as
 * `bedrockModelId`.
 *
 * The provider is cached (memoized per role ARN) rather than rebuilt on
 * every call: `fromTemporaryCredentials` already handles refreshing the
 * underlying STS session before it expires, so there's nothing to gain from
 * discarding it, and every AWS SDK client constructed during one Lambda
 * invocation shares the same assumed-role session.
 */
export function targetEnvironmentCredentials(): AwsCredentialIdentityProvider | undefined {
  const roleArn = loadConfig().targetEnvironmentRoleArn;
  if (!roleArn) {
    return undefined;
  }
  if (cachedRoleArn !== roleArn) {
    cachedProvider = fromTemporaryCredentials({
      params: { RoleArn: roleArn, RoleSessionName: 'weaklink-inspection' },
    });
    cachedRoleArn = roleArn;
  }
  return cachedProvider;
}
