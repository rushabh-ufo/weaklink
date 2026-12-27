import { fireEvent, render, screen } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';
import { GraphView } from '../../../src/components/graph/GraphView';
import { DependencyGraph } from '../../../src/models/graph.model';

const GRAPH: DependencyGraph = {
  analysisId: 'analysis-1',
  nodes: [
    { id: 'fn-critical', type: 'LAMBDA', label: 'checkout-fn', accountId: '123456789012', region: 'us-east-1', riskTier: 'CRITICAL' },
    { id: 'fn-low', type: 'LAMBDA', label: 'audit-fn', accountId: '123456789012', region: 'us-east-1', riskTier: 'LOW' },
    { id: 'arn:sqs:trigger-q', type: 'AWS_SERVICE', serviceType: 'SQS', label: 'trigger-q', accountId: '123456789012', region: 'us-east-1' },
    { id: 'arn:sns:audit-topic', type: 'AWS_SERVICE', serviceType: 'SNS', label: 'audit-topic', accountId: '123456789012', region: 'us-east-1' },
  ],
  edges: [
    { source: 'arn:sqs:trigger-q', target: 'fn-critical', direction: 'INBOUND_TRIGGER' },
    { source: 'arn:sns:audit-topic', target: 'fn-low', direction: 'INBOUND_TRIGGER' },
  ],
};

describe('GraphView', () => {
  it('renders a node for every function and service', () => {
    render(<GraphView graph={GRAPH} onSelectLambda={vi.fn()} />);

    expect(screen.getByText('checkout-fn')).toBeInTheDocument();
    expect(screen.getByText('audit-fn')).toBeInTheDocument();
    expect(screen.getByText('trigger-q')).toBeInTheDocument();
    expect(screen.getByText('audit-topic')).toBeInTheDocument();
  });

  it('calls onSelectLambda with the function ARN when a Lambda node is clicked', () => {
    const onSelectLambda = vi.fn();
    render(<GraphView graph={GRAPH} onSelectLambda={onSelectLambda} />);

    fireEvent.click(screen.getByText('checkout-fn'));

    expect(onSelectLambda).toHaveBeenCalledWith('fn-critical');
  });

  it('hides functions (and their now-disconnected service) that do not match the risk-level filter', () => {
    render(<GraphView graph={GRAPH} onSelectLambda={vi.fn()} />);

    fireEvent.click(screen.getByRole('button', { name: 'CRITICAL' }));

    expect(screen.getByText('checkout-fn')).toBeInTheDocument();
    expect(screen.getByText('trigger-q')).toBeInTheDocument();
    expect(screen.queryByText('audit-fn')).not.toBeInTheDocument();
    expect(screen.queryByText('audit-topic')).not.toBeInTheDocument();
  });
});
