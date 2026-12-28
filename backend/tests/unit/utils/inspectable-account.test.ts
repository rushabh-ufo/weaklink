import { assertInspectableAccount, inspectableAccountId } from '../../../src/utils/inspectable-account';
import { RequestValidationError } from '../../../src/utils/request-validation';

describe('inspectable account', () => {
  afterEach(() => {
    delete process.env.TARGET_ENVIRONMENT_ROLE_ARN;
  });

  it('reads the account from the inspection role ARN', () => {
    process.env.TARGET_ENVIRONMENT_ROLE_ARN = 'arn:aws:iam::111122223333:role/weaklink-inspection-dev';
    expect(inspectableAccountId()).toBe('111122223333');
  });

  it('is unknown without a role, or with a malformed ARN, and then checks nothing', () => {
    expect(inspectableAccountId()).toBeUndefined();
    expect(() => assertInspectableAccount('999988887777')).not.toThrow();

    process.env.TARGET_ENVIRONMENT_ROLE_ARN = 'not-an-arn';
    expect(inspectableAccountId()).toBeUndefined();
    expect(() => assertInspectableAccount('999988887777')).not.toThrow();
  });

  it('throws a validation error naming both accounts on a mismatch', () => {
    process.env.TARGET_ENVIRONMENT_ROLE_ARN = 'arn:aws:iam::111122223333:role/weaklink-inspection-dev';
    expect(() => assertInspectableAccount('111122223333')).not.toThrow();
    let error: unknown;
    try {
      assertInspectableAccount('999988887777');
    } catch (e) {
      error = e;
    }
    expect(error).toBeInstanceOf(RequestValidationError);
    expect((error as RequestValidationError).code).toBe('ACCOUNT_NOT_INSPECTABLE');
    expect((error as Error).message).toMatch(/111122223333.*999988887777/);
  });
});
