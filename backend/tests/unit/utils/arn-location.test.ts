import { parseArnLocation } from '../../../src/utils/arn-location';

describe('parseArnLocation', () => {
  it('extracts region and account from a standard ARN', () => {
    expect(parseArnLocation('arn:aws:lambda:us-east-1:123456789012:function:my-fn')).toEqual({
      region: 'us-east-1',
      accountId: '123456789012',
    });
  });

  it('returns undefined region/account for an ARN shape that leaves them blank (e.g. S3)', () => {
    expect(parseArnLocation('arn:aws:s3:::my-bucket')).toEqual({ region: undefined, accountId: undefined });
  });

  it('returns an empty object for a non-ARN string', () => {
    expect(parseArnLocation('not-an-arn')).toEqual({});
  });

  it('returns an empty object for a too-short ARN', () => {
    expect(parseArnLocation('arn:aws:s3')).toEqual({});
  });
});
