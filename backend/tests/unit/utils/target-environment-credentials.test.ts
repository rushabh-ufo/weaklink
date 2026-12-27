const fromTemporaryCredentials = jest.fn();
jest.mock('@aws-sdk/credential-providers', () => ({
  fromTemporaryCredentials: (...args: unknown[]) => fromTemporaryCredentials(...args),
}));

const ORIGINAL_ENV = process.env;

describe('targetEnvironmentCredentials', () => {
  beforeEach(() => {
    jest.resetModules();
    fromTemporaryCredentials.mockReset();
    process.env = { ...ORIGINAL_ENV };
  });

  afterAll(() => {
    process.env = ORIGINAL_ENV;
  });

  it('returns undefined when TARGET_ENVIRONMENT_ROLE_ARN is not configured', async () => {
    delete process.env.TARGET_ENVIRONMENT_ROLE_ARN;
    const { targetEnvironmentCredentials } = await import('../../../src/utils/target-environment-credentials');

    expect(targetEnvironmentCredentials()).toBeUndefined();
    expect(fromTemporaryCredentials).not.toHaveBeenCalled();
  });

  it('assumes the configured role via sts:AssumeRole with a fixed session name', async () => {
    process.env.TARGET_ENVIRONMENT_ROLE_ARN = 'arn:aws:iam::123456789012:role/inspection';
    const provider = jest.fn();
    fromTemporaryCredentials.mockReturnValue(provider);
    const { targetEnvironmentCredentials } = await import('../../../src/utils/target-environment-credentials');

    const result = targetEnvironmentCredentials();

    expect(result).toBe(provider);
    expect(fromTemporaryCredentials).toHaveBeenCalledWith({
      params: { RoleArn: 'arn:aws:iam::123456789012:role/inspection', RoleSessionName: 'weaklink-inspection' },
    });
  });

  it('caches the provider across calls for the same role ARN, rather than re-assuming the role every time', async () => {
    process.env.TARGET_ENVIRONMENT_ROLE_ARN = 'arn:aws:iam::123456789012:role/inspection';
    fromTemporaryCredentials.mockReturnValue(jest.fn());
    const { targetEnvironmentCredentials } = await import('../../../src/utils/target-environment-credentials');

    const first = targetEnvironmentCredentials();
    const second = targetEnvironmentCredentials();

    expect(first).toBe(second);
    expect(fromTemporaryCredentials).toHaveBeenCalledTimes(1);
  });
});
