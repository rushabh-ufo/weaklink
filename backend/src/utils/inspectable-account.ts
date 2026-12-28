import { loadConfig } from '../config/application-config';
import { RequestValidationError } from './request-validation';

/**
 * The one AWS account this deployment can inspect: the account that owns
 * `TARGET_ENVIRONMENT_ROLE_ARN`, read from that ARN
 * (`arn:aws:iam::<account>:role/<name>`). Undefined when no role is
 * configured (local `sam local`, unit tests), in which case calls use the
 * caller's own credentials and the account can't be known up front.
 *
 * Until multi-account support exists, the `accountId` on an analysis is
 * only a label: every scan runs against this account, whatever ID the
 * request names. Checking the two match keeps a scan from being saved and
 * shown under the wrong account. See docs/authentication.md and docs/design/DESIGN.md §13.
 */
export function inspectableAccountId(): string | undefined {
  const roleArn = loadConfig().targetEnvironmentRoleArn;
  if (!roleArn) return undefined;
  const account = roleArn.split(':')[4];
  return account && /^\d{12}$/.test(account) ? account : undefined;
}

/** Throws a 400-mapped validation error when `accountId` isn't the account this deployment can inspect. */
export function assertInspectableAccount(accountId: string): void {
  const inspectable = inspectableAccountId();
  if (inspectable && accountId !== inspectable) {
    throw new RequestValidationError(
      'ACCOUNT_NOT_INSPECTABLE',
      `This deployment can only analyze AWS account ${inspectable}, not ${accountId}. ` +
        'Analyzing other accounts is not supported yet.',
    );
  }
}
