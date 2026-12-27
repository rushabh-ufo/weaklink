import { describe, expect, it } from 'vitest';
import { buildLocalGraph } from '../../src/utils/build-local-graph';
import { FunctionDetail } from '../../src/models/function.model';

function detail(overrides: Partial<FunctionDetail> = {}): FunctionDetail {
  return {
    analysisId: 'analysis-1',
    functionArn: 'arn:aws:lambda:us-east-1:123456789012:function:my-fn',
    functionName: 'my-fn',
    analysisStatus: 'COMPLETE',
    config: { runtime: 'nodejs22.x', memorySizeMb: 256, timeoutSeconds: 10, architectures: ['arm64'], packageType: 'Zip' },
    dependencies: [],
    ...overrides,
  };
}

describe('buildLocalGraph', () => {
  it('parses the analyzed function\'s own account/region from its ARN', () => {
    const graph = buildLocalGraph(detail());

    const selfNode = graph.nodes.find((n) => n.id === detail().functionArn);
    expect(selfNode).toMatchObject({ accountId: '123456789012', region: 'us-east-1' });
  });

  it('parses a dependency target\'s own account/region from its ARN, independent of the function\'s own region', () => {
    const graph = buildLocalGraph(
      detail({
        dependencies: [
          { targetType: 'SQS', targetId: 'arn:aws:sqs:us-west-2:999999999999:cross-region-q', direction: 'OUTBOUND_CALL', confidence: 'HIGH', discoveryMethods: ['IAM_PERMISSION'] },
        ],
      }),
    );

    const depNode = graph.nodes.find((n) => n.id === 'arn:aws:sqs:us-west-2:999999999999:cross-region-q');
    expect(depNode).toMatchObject({ accountId: '999999999999', region: 'us-west-2' });
  });

  it('falls back to the function\'s own account/region for a dependency ARN with no region/account segment (e.g. S3)', () => {
    const graph = buildLocalGraph(
      detail({
        dependencies: [
          { targetType: 'S3', targetId: 'arn:aws:s3:::my-bucket', direction: 'OUTBOUND_CALL', confidence: 'MEDIUM', discoveryMethods: ['ENV_VAR_PATTERN'] },
        ],
      }),
    );

    const depNode = graph.nodes.find((n) => n.id === 'arn:aws:s3:::my-bucket');
    expect(depNode).toMatchObject({ accountId: '123456789012', region: 'us-east-1' });
  });
});
