import { parseAllowStatements } from '../../../../src/services/dependencies/iam-policy-parser';

function urlEncodedPolicy(statements: unknown[]): string {
  return encodeURIComponent(JSON.stringify({ Version: '2012-10-17', Statement: statements }));
}

describe('parseAllowStatements', () => {
  it('returns an empty array when no document is given', () => {
    expect(parseAllowStatements(undefined)).toEqual([]);
  });

  it('returns an empty array for malformed input', () => {
    expect(parseAllowStatements('%not-valid-encoding%%%')).toEqual([]);
  });

  it('decodes a URL-encoded policy document and extracts Allow statements', () => {
    const doc = urlEncodedPolicy([
      {
        Sid: 'ReadOrders',
        Effect: 'Allow',
        Action: ['dynamodb:GetItem', 'dynamodb:Query'],
        Resource: 'arn:aws:dynamodb:us-east-1:123456789012:table/Orders',
      },
    ]);

    expect(parseAllowStatements(doc)).toEqual([
      {
        sid: 'ReadOrders',
        actions: ['dynamodb:GetItem', 'dynamodb:Query'],
        resources: ['arn:aws:dynamodb:us-east-1:123456789012:table/Orders'],
      },
    ]);
  });

  it('handles a single statement object (not wrapped in an array) and a single string Resource/Action', () => {
    const doc = urlEncodedPolicy([]);
    const singleStatementDoc = encodeURIComponent(
      JSON.stringify({
        Statement: { Effect: 'Allow', Action: 's3:GetObject', Resource: 'arn:aws:s3:::my-bucket/*' },
      }),
    );
    expect(parseAllowStatements(doc)).toEqual([]);
    expect(parseAllowStatements(singleStatementDoc)).toEqual([
      { sid: undefined, actions: ['s3:GetObject'], resources: ['arn:aws:s3:::my-bucket/*'] },
    ]);
  });

  it('ignores Deny statements', () => {
    const doc = urlEncodedPolicy([
      { Effect: 'Deny', Action: '*', Resource: '*' },
      { Effect: 'Allow', Action: 'sns:Publish', Resource: 'arn:aws:sns:us-east-1:123456789012:my-topic' },
    ]);

    const statements = parseAllowStatements(doc);
    expect(statements).toHaveLength(1);
    expect(statements[0].resources).toEqual(['arn:aws:sns:us-east-1:123456789012:my-topic']);
  });

  it('ignores Allow statements with no Resource', () => {
    const doc = urlEncodedPolicy([{ Effect: 'Allow', Action: 'logs:CreateLogGroup' }]);
    expect(parseAllowStatements(doc)).toEqual([]);
  });

  it('also handles a plain (non-URL-encoded) JSON document', () => {
    const doc = JSON.stringify({
      Statement: [{ Effect: 'Allow', Action: 'sqs:SendMessage', Resource: 'arn:aws:sqs:us-east-1:123456789012:q' }],
    });
    expect(parseAllowStatements(doc)).toEqual([
      { sid: undefined, actions: ['sqs:SendMessage'], resources: ['arn:aws:sqs:us-east-1:123456789012:q'] },
    ]);
  });
});
