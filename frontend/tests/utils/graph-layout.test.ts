import { describe, expect, it } from 'vitest';
import { filterGraphByRiskLevel, layoutGraph } from '../../src/utils/graph-layout';
import { DependencyGraph } from '../../src/models/graph.model';

const GRAPH: DependencyGraph = {
  analysisId: 'analysis-1',
  nodes: [
    { id: 'fn-critical', type: 'LAMBDA', label: 'checkout-fn', accountId: '123456789012', region: 'us-east-1', riskTier: 'CRITICAL' },
    { id: 'fn-low', type: 'LAMBDA', label: 'audit-fn', accountId: '123456789012', region: 'us-east-1', riskTier: 'LOW' },
    { id: 'fn-failed', type: 'LAMBDA', label: 'broken-fn', accountId: '123456789012', region: 'us-east-1' }, // no riskTier — FAILED
    { id: 'arn:sqs:trigger-q', type: 'AWS_SERVICE', serviceType: 'SQS', label: 'trigger-q', accountId: '123456789012', region: 'us-east-1' },
    { id: 'arn:ddb:orders', type: 'AWS_SERVICE', serviceType: 'DYNAMODB', label: 'orders', accountId: '123456789012', region: 'us-east-1' },
    { id: 'arn:sns:audit-topic', type: 'AWS_SERVICE', serviceType: 'SNS', label: 'audit-topic', accountId: '123456789012', region: 'us-east-1' },
  ],
  edges: [
    { source: 'arn:sqs:trigger-q', target: 'fn-critical', direction: 'INBOUND_TRIGGER' },
    { source: 'fn-critical', target: 'arn:ddb:orders', direction: 'OUTBOUND_CALL' },
    { source: 'arn:sns:audit-topic', target: 'fn-low', direction: 'INBOUND_TRIGGER' },
  ],
};

describe('filterGraphByRiskLevel', () => {
  it('returns every node/edge when no risk level is selected', () => {
    const result = filterGraphByRiskLevel(GRAPH, new Set());
    expect(result.nodes).toHaveLength(6);
    expect(result.edges).toHaveLength(3);
  });

  it('keeps only Lambdas matching the selected tiers, dropping FAILED functions (no tier)', () => {
    const result = filterGraphByRiskLevel(GRAPH, new Set(['CRITICAL']));
    expect(result.nodes.map((n) => n.id).sort()).toEqual(['arn:ddb:orders', 'arn:sqs:trigger-q', 'fn-critical'].sort());
  });

  it('drops a service node once none of its connected Lambdas remain visible', () => {
    const result = filterGraphByRiskLevel(GRAPH, new Set(['CRITICAL']));
    // audit-topic only connects to fn-low, which the CRITICAL filter excludes.
    expect(result.nodes.find((n) => n.id === 'arn:sns:audit-topic')).toBeUndefined();
    expect(result.edges).toEqual([
      { source: 'arn:sqs:trigger-q', target: 'fn-critical', direction: 'INBOUND_TRIGGER' },
      { source: 'fn-critical', target: 'arn:ddb:orders', direction: 'OUTBOUND_CALL' },
    ]);
  });

  it('drops every node when the filter matches nothing', () => {
    const result = filterGraphByRiskLevel(GRAPH, new Set(['MEDIUM']));
    expect(result.nodes).toHaveLength(0);
    expect(result.edges).toHaveLength(0);
  });
});

describe('layoutGraph', () => {
  it('places INBOUND_TRIGGER-only services on the left, OUTBOUND_CALL-only services on the right, and Lambdas in the middle', () => {
    const positioned = layoutGraph(GRAPH.nodes, GRAPH.edges);
    const byId = new Map(positioned.map((n) => [n.id, n]));

    expect(byId.get('arn:sqs:trigger-q')?.column).toBe('left');
    expect(byId.get('arn:sns:audit-topic')?.column).toBe('left');
    expect(byId.get('arn:ddb:orders')?.column).toBe('right');
    expect(byId.get('fn-critical')?.column).toBe('middle');
    expect(byId.get('fn-low')?.column).toBe('middle');

    // left/middle/right occupy strictly increasing x.
    const leftX = byId.get('arn:sqs:trigger-q')!.x;
    const middleX = byId.get('fn-critical')!.x;
    const rightX = byId.get('arn:ddb:orders')!.x;
    expect(leftX).toBeLessThan(middleX);
    expect(middleX).toBeLessThan(rightX);
  });

  it('orders the Lambda column by risk severity, most severe first', () => {
    const positioned = layoutGraph(GRAPH.nodes, GRAPH.edges);
    const lambdas = positioned.filter((n) => n.column === 'middle').sort((a, b) => a.y - b.y);
    expect(lambdas.map((n) => n.id)).toEqual(['fn-critical', 'fn-low', 'fn-failed']);
  });

  it('gives every node in a column a distinct, non-overlapping y position', () => {
    const positioned = layoutGraph(GRAPH.nodes, GRAPH.edges);
    const middleYs = positioned.filter((n) => n.column === 'middle').map((n) => n.y);
    expect(new Set(middleYs).size).toBe(middleYs.length);
  });
});
