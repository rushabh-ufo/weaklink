import { DEMO_FUNCTION_FIXTURES } from '../../../src/demo/demo-fixtures';
import { RiskEngineService } from '../../../src/services/risk-engine.service';
import { RiskTier } from '../../../src/models/risk-result.model';

/**
 * Proves the demo dataset's central claim: every fixture, run through the
 * exact same `RiskEngineService` a real analysis uses, produces the tier its
 * comment in `demo-fixtures.ts` predicts. This is the fixture file grading
 * itself against the real engine — if a fixture's inputs don't actually
 * produce the intended tier, this test (not a hardcoded score anywhere)
 * catches it.
 */
const EXPECTED_TIERS: Record<string, RiskTier> = {
  'orders-api-create': 'LOW',
  'orders-api-get': 'LOW',
  'image-thumbnail-generator': 'MEDIUM',
  'order-events-processor': 'HIGH',
  'scheduled-report-export': 'MEDIUM',
  'order-fulfillment-dispatcher': 'HIGH',
  'inventory-updater': 'LOW',
  'payment-webhook-handler': 'HIGH',
  'audit-log-archiver': 'LOW',
  'legacy-order-sync': 'CRITICAL',
};

describe('demo fixtures', () => {
  const riskEngine = new RiskEngineService();

  it('generates approximately 10 functions', () => {
    expect(DEMO_FUNCTION_FIXTURES.length).toBeGreaterThanOrEqual(9);
    expect(DEMO_FUNCTION_FIXTURES.length).toBeLessThanOrEqual(11);
  });

  it('has a unique functionArn per fixture, and a matching functionArn across config/metrics/resilience', () => {
    const arns = DEMO_FUNCTION_FIXTURES.map((f) => f.config.functionArn);
    expect(new Set(arns).size).toBe(arns.length);
    for (const fixture of DEMO_FUNCTION_FIXTURES) {
      expect(fixture.metrics.functionArn).toBe(fixture.config.functionArn);
      expect(fixture.resilience.functionArn).toBe(fixture.config.functionArn);
    }
  });

  it.each(DEMO_FUNCTION_FIXTURES.map((f) => [f.config.functionName, f] as const))(
    '%s scores into its expected risk tier using the real RiskEngineService',
    (functionName, fixture) => {
      const expectedTier = EXPECTED_TIERS[functionName];
      expect(expectedTier).toBeDefined();

      const result = riskEngine.score(fixture.config, fixture.dependencies, fixture.metrics, fixture.dependencyHealth, fixture.resilience);

      expect(result.riskLevel).toBe(expectedTier);
    },
  );

  it('covers all four risk tiers across the dataset', () => {
    const tiers = new Set(Object.values(EXPECTED_TIERS));
    expect(tiers).toEqual(new Set<RiskTier>(['LOW', 'MEDIUM', 'HIGH', 'CRITICAL']));
  });

  it('includes the five requested dependency patterns', () => {
    const byName = new Map(DEMO_FUNCTION_FIXTURES.map((f) => [f.config.functionName, f]));
    const hasInbound = (name: string, type: string) =>
      byName.get(name)?.dependencies.some((d) => d.direction === 'INBOUND_TRIGGER' && d.targetType === type);
    const hasOutbound = (name: string, type: string) =>
      byName.get(name)?.dependencies.some((d) => d.direction === 'OUTBOUND_CALL' && d.targetType === type);

    // API Gateway -> Lambda -> DynamoDB
    expect(hasInbound('orders-api-create', 'API_GATEWAY')).toBe(true);
    expect(hasOutbound('orders-api-create', 'DYNAMODB')).toBe(true);

    // S3 -> Lambda -> DynamoDB
    expect(hasInbound('image-thumbnail-generator', 'S3')).toBe(true);
    expect(hasOutbound('image-thumbnail-generator', 'DYNAMODB')).toBe(true);

    // SQS -> Lambda -> external processing (no discoverable AWS outbound dependency)
    expect(hasInbound('order-events-processor', 'SQS')).toBe(true);
    expect(byName.get('order-events-processor')?.dependencies.filter((d) => d.direction === 'OUTBOUND_CALL')).toHaveLength(0);

    // EventBridge -> Lambda -> S3
    expect(hasInbound('scheduled-report-export', 'EVENTBRIDGE')).toBe(true);
    expect(hasOutbound('scheduled-report-export', 'S3')).toBe(true);

    // Lambda -> Lambda -> DynamoDB
    expect(hasOutbound('order-fulfillment-dispatcher', 'LAMBDA')).toBe(true);
    expect(hasOutbound('inventory-updater', 'DYNAMODB')).toBe(true);
    const dispatcherLambdaDep = byName
      .get('order-fulfillment-dispatcher')
      ?.dependencies.find((d) => d.direction === 'OUTBOUND_CALL' && d.targetType === 'LAMBDA');
    expect(dispatcherLambdaDep?.targetId).toBe(byName.get('inventory-updater')?.config.functionArn);
  });
});
