import {
  IAMClient,
  ListRolePoliciesCommand,
  GetRolePolicyCommand,
  ListAttachedRolePoliciesCommand,
  GetPolicyCommand,
  GetPolicyVersionCommand,
} from '@aws-sdk/client-iam';
import { IamPolicyDependencyResolver } from '../../../../src/services/dependencies/iam-policy-dependency.resolver';
import { OutboundResolverContext } from '../../../../src/services/dependencies/outbound-dependency-resolver';

function mockIamClient(sendImpl: (command: unknown) => unknown) {
  const client = new IAMClient({ region: 'us-east-1' });
  jest.spyOn(client, 'send').mockImplementation(sendImpl as never);
  return client;
}

function baseContext(overrides: Partial<OutboundResolverContext> = {}): OutboundResolverContext {
  return {
    functionArn: 'arn:aws:lambda:us-east-1:123456789012:function:my-fn',
    functionName: 'my-fn',
    executionRoleArn: 'arn:aws:iam::123456789012:role/my-fn-role',
    environmentVariables: {},
    codeSizeBytes: 1024,
    packageType: 'Zip',
    ...overrides,
  };
}

function encodedDoc(statements: unknown[]): string {
  return encodeURIComponent(JSON.stringify({ Statement: statements }));
}

describe('IamPolicyDependencyResolver', () => {
  it('reports dependencies found in both inline and attached managed policies, all at LOW confidence', async () => {
    const client = mockIamClient((command) => {
      if (command instanceof ListRolePoliciesCommand) {
        return Promise.resolve({ PolicyNames: ['inline-policy'] });
      }
      if (command instanceof GetRolePolicyCommand) {
        return Promise.resolve({
          PolicyDocument: encodedDoc([
            {
              Sid: 'ReadOrders',
              Effect: 'Allow',
              Action: 'dynamodb:GetItem',
              Resource: 'arn:aws:dynamodb:us-east-1:123456789012:table/Orders',
            },
          ]),
        });
      }
      if (command instanceof ListAttachedRolePoliciesCommand) {
        return Promise.resolve({
          AttachedPolicies: [{ PolicyName: 'managed', PolicyArn: 'arn:aws:iam::aws:policy/managed' }],
        });
      }
      if (command instanceof GetPolicyCommand) {
        return Promise.resolve({ Policy: { DefaultVersionId: 'v2' } });
      }
      if (command instanceof GetPolicyVersionCommand) {
        return Promise.resolve({
          PolicyVersion: {
            Document: encodedDoc([
              { Effect: 'Allow', Action: 's3:PutObject', Resource: 'arn:aws:s3:::uploads-bucket/*' },
            ]),
          },
        });
      }
      throw new Error('unexpected command');
    });

    const resolver = new IamPolicyDependencyResolver(client);
    const records = await resolver.resolveDependencies(baseContext());

    expect(records).toHaveLength(2);
    records.forEach((record) => {
      expect(record.direction).toBe('OUTBOUND_CALL');
      expect(record.confidence).toBe('LOW');
      expect(record.discoveryMethods).toEqual(['IAM_PERMISSION']);
    });
    expect(records.find((r) => r.targetType === 'DYNAMODB')?.targetId).toBe(
      'arn:aws:dynamodb:us-east-1:123456789012:table/Orders',
    );
    expect(records.find((r) => r.targetType === 'S3')?.targetId).toBe('arn:aws:s3:::uploads-bucket');
  });

  it('returns an empty array when the execution role ARN cannot be parsed', async () => {
    const client = mockIamClient(() => Promise.resolve({}));
    const resolver = new IamPolicyDependencyResolver(client);

    const records = await resolver.resolveDependencies(
      baseContext({ executionRoleArn: 'not-a-role-arn' }),
    );

    expect(records).toEqual([]);
    expect(client.send).not.toHaveBeenCalled();
  });

  it('does not throw when listing policies fails, and still returns whatever else succeeded', async () => {
    const client = mockIamClient((command) => {
      if (command instanceof ListRolePoliciesCommand) {
        return Promise.reject(new Error('AccessDenied'));
      }
      if (command instanceof ListAttachedRolePoliciesCommand) {
        return Promise.resolve({ AttachedPolicies: [] });
      }
      throw new Error('unexpected command');
    });

    const resolver = new IamPolicyDependencyResolver(client);
    const records = await resolver.resolveDependencies(baseContext());

    expect(records).toEqual([]);
  });

  it('ignores wildcard-only resources and unsupported services', async () => {
    const client = mockIamClient((command) => {
      if (command instanceof ListRolePoliciesCommand) {
        return Promise.resolve({ PolicyNames: ['inline-policy'] });
      }
      if (command instanceof GetRolePolicyCommand) {
        return Promise.resolve({
          PolicyDocument: encodedDoc([
            { Effect: 'Allow', Action: 'dynamodb:*', Resource: '*' },
            { Effect: 'Allow', Action: 'ec2:DescribeInstances', Resource: '*' },
          ]),
        });
      }
      if (command instanceof ListAttachedRolePoliciesCommand) {
        return Promise.resolve({ AttachedPolicies: [] });
      }
      throw new Error('unexpected command');
    });

    const resolver = new IamPolicyDependencyResolver(client);
    const records = await resolver.resolveDependencies(baseContext());

    expect(records).toEqual([]);
  });
});
