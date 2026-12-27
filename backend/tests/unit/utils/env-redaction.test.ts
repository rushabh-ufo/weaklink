import { redactEnvironmentVariables } from '../../../src/utils/env-redaction';

describe('redactEnvironmentVariables', () => {
  it('returns an empty object when no variables are given', () => {
    expect(redactEnvironmentVariables(undefined)).toEqual({});
  });

  it('redacts keys that look secret-like', () => {
    const result = redactEnvironmentVariables({
      DB_PASSWORD: 'hunter2',
      STRIPE_API_KEY: 'sk_live_123',
      AUTH_TOKEN: 'abc',
      PLAIN_CONFIG: 'value',
    });

    expect(result.DB_PASSWORD).toBe('***REDACTED***');
    expect(result.STRIPE_API_KEY).toBe('***REDACTED***');
    expect(result.AUTH_TOKEN).toBe('***REDACTED***');
    expect(result.PLAIN_CONFIG).toBe('value');
  });

  it('returns raw values when includeUnredacted is true', () => {
    const result = redactEnvironmentVariables({ DB_PASSWORD: 'hunter2' }, true);
    expect(result.DB_PASSWORD).toBe('hunter2');
  });

  it('does not redact an ARN even when the key looks secret-like', () => {
    const result = redactEnvironmentVariables({
      DB_CREDENTIALS_SECRET_ARN: 'arn:aws:secretsmanager:us-east-1:123456789012:secret:prod-db-AbC123',
      DB_PASSWORD_PARAM_ARN: 'arn:aws:ssm:us-east-1:123456789012:parameter/prod/db-password',
    });

    expect(result.DB_CREDENTIALS_SECRET_ARN).toBe(
      'arn:aws:secretsmanager:us-east-1:123456789012:secret:prod-db-AbC123',
    );
    expect(result.DB_PASSWORD_PARAM_ARN).toBe('arn:aws:ssm:us-east-1:123456789012:parameter/prod/db-password');
  });

  it('still redacts a secret-like key whose value is not an ARN', () => {
    const result = redactEnvironmentVariables({ DB_PASSWORD_PARAM_ARN: 'not-actually-an-arn' });
    expect(result.DB_PASSWORD_PARAM_ARN).toBe('***REDACTED***');
  });
});
