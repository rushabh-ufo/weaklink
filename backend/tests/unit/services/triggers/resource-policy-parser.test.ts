import { parseResourcePolicyGrants } from '../../../../src/services/triggers/resource-policy-parser';

function policyJson(statements: unknown[]): string {
  return JSON.stringify({ Version: '2012-10-17', Id: 'default', Statement: statements });
}

describe('parseResourcePolicyGrants', () => {
  it('returns an empty array when no policy is present', () => {
    expect(parseResourcePolicyGrants(undefined)).toEqual([]);
  });

  it('returns an empty array for malformed JSON', () => {
    expect(parseResourcePolicyGrants('{not json')).toEqual([]);
  });

  it('extracts a grant with SourceArn and SourceAccount conditions', () => {
    const policy = policyJson([
      {
        Sid: 's3invoke',
        Effect: 'Allow',
        Principal: { Service: 's3.amazonaws.com' },
        Action: 'lambda:InvokeFunction',
        Resource: 'arn:aws:lambda:us-east-1:123456789012:function:my-fn',
        Condition: {
          ArnLike: { 'AWS:SourceArn': 'arn:aws:s3:::my-bucket' },
          StringEquals: { 'AWS:SourceAccount': '123456789012' },
        },
      },
    ]);

    const grants = parseResourcePolicyGrants(policy);

    expect(grants).toEqual([
      {
        sid: 's3invoke',
        principalService: 's3.amazonaws.com',
        sourceArn: 'arn:aws:s3:::my-bucket',
        sourceAccount: '123456789012',
        action: 'lambda:InvokeFunction',
      },
    ]);
  });

  it('ignores statements that deny or grant a different action', () => {
    const policy = policyJson([
      {
        Effect: 'Deny',
        Principal: { Service: 's3.amazonaws.com' },
        Action: 'lambda:InvokeFunction',
        Condition: { ArnLike: { 'AWS:SourceArn': 'arn:aws:s3:::denied-bucket' } },
      },
      {
        Effect: 'Allow',
        Principal: { Service: 's3.amazonaws.com' },
        Action: 'lambda:GetFunction',
      },
    ]);

    expect(parseResourcePolicyGrants(policy)).toEqual([]);
  });

  it('handles multiple statements for different services', () => {
    const policy = policyJson([
      {
        Effect: 'Allow',
        Principal: { Service: 'sns.amazonaws.com' },
        Action: 'lambda:InvokeFunction',
        Condition: { ArnLike: { 'AWS:SourceArn': 'arn:aws:sns:us-east-1:123456789012:my-topic' } },
      },
      {
        Effect: 'Allow',
        Principal: { Service: 'events.amazonaws.com' },
        Action: ['lambda:InvokeFunction'],
        Condition: { ArnLike: { 'aws:sourcearn': 'arn:aws:events:us-east-1:123456789012:rule/my-rule' } },
      },
    ]);

    const grants = parseResourcePolicyGrants(policy);

    expect(grants).toHaveLength(2);
    expect(grants[0].principalService).toBe('sns.amazonaws.com');
    expect(grants[1].principalService).toBe('events.amazonaws.com');
    expect(grants[1].sourceArn).toBe('arn:aws:events:us-east-1:123456789012:rule/my-rule');
  });
});
