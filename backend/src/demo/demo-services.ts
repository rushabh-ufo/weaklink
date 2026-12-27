import { LambdaFunctionConfig } from '../models/lambda-function.model';
import { DependencyRecord } from '../models/dependency.model';
import { DependencyHealthSnapshot } from '../models/dependency-health.model';
import { ResilienceAssessment } from '../models/resilience.model';
import { FunctionMetricsSummary } from '../models/lambda-metrics.model';
import {
  LambdaDiscoverer,
  DependencyDiscoverer,
  MetricsProvider,
  DependencyHealthProvider,
  ResilienceAnalyzer,
} from '../services/analysis-orchestrator.service';
import { DependencyIdentity } from '../services/dependency-health.service';
import { DEMO_FUNCTION_FIXTURES, DemoFunctionFixture } from './demo-fixtures';

/**
 * Demo-mode implementations of the five AWS-calling collaborators
 * `AnalysisOrchestratorService` depends on (see that file's
 * `LambdaDiscoverer`/`DependencyDiscoverer`/`MetricsProvider`/
 * `DependencyHealthProvider`/`ResilienceAnalyzer` interfaces) — each just
 * looks up the matching `DemoFunctionFixture` and returns its pre-canned
 * data instead of calling any AWS API. None of these construct an AWS SDK
 * client, so demo mode needs no AWS credentials, no
 * `TargetEnvironmentRoleArn`, and no network access at all — see
 * docs/demo-mode.md.
 *
 * `AnalysisOrchestratorService` itself is completely unmodified and
 * unaware any of this exists: `RiskEngineService`/`AiRiskAnalysisService`/
 * `AnalysisRepository`/the dependency-graph builder all run exactly as they
 * do for a real analysis, on whichever of these fixtures'
 * data was "discovered".
 */

function fixtureByArn(functionArn: string): DemoFunctionFixture | undefined {
  return DEMO_FUNCTION_FIXTURES.find((f) => f.config.functionArn === functionArn);
}

/**
 * Always returns the full fixed dataset, regardless of `scope` or which
 * region it's asked about — demo mode is one fixed dataset, not a real
 * per-region inventory. If a demo job is configured with more than one
 * region, every region's "discovery" returns the same ten functions again
 * (harmless — the second region's writes just overwrite the first's with
 * identical data — but not particularly useful); demo jobs are expected to
 * use a single region, which `start-analysis` already defaults to when
 * `regions` is omitted.
 */
export class DemoLambdaDiscoveryService implements LambdaDiscoverer {
  async discoverFunctions(): Promise<LambdaFunctionConfig[]> {
    return DEMO_FUNCTION_FIXTURES.map((f) => f.config);
  }
}

export class DemoDependencyDiscoveryService implements DependencyDiscoverer {
  async resolveDependencies(functionConfig: LambdaFunctionConfig): Promise<DependencyRecord[]> {
    return fixtureByArn(functionConfig.functionArn)?.dependencies ?? [];
  }
}

export class DemoCloudWatchService implements MetricsProvider {
  async getFunctionMetrics(identity: { functionArn: string }): Promise<FunctionMetricsSummary> {
    const fixture = fixtureByArn(identity.functionArn);
    if (fixture) {
      return fixture.metrics;
    }
    // Should be unreachable — every function this service is ever asked about
    // came from DemoLambdaDiscoveryService's own fixture list — but a
    // metrics-fetch failure is a normal, already-handled outcome (see
    // AnalysisOrchestratorService's per-function failure isolation), so this
    // degrades the same way a real "CloudWatch call failed" would rather than
    // throwing something unexpected.
    return {
      functionArn: identity.functionArn,
      functionName: identity.functionArn,
      windowStart: new Date(0).toISOString(),
      windowEnd: new Date(0).toISOString(),
      status: 'UNAVAILABLE',
      hasInvocations: false,
      invocations: 0,
      errors: 0,
      throttles: 0,
      errorRatePercent: null,
      throttleRatePercent: null,
      durationAvgMs: null,
      durationP95Ms: null,
      concurrentExecutionsMax: 0,
      errorReason: 'No demo fixture found for this function ARN.',
    };
  }
}

export class DemoDependencyHealthService implements DependencyHealthProvider {
  async getHealthSnapshots(dependencies: DependencyIdentity[]): Promise<Map<string, DependencyHealthSnapshot>> {
    // Every demo fixture already carries its own dependencyHealth, keyed by
    // its dependencies' targetIds — pool them all and return whichever
    // entries match what was asked for, exactly as the real
    // DependencyHealthService returns only the subset it could resolve.
    const byTargetId = new Map<string, DependencyHealthSnapshot>();
    for (const fixture of DEMO_FUNCTION_FIXTURES) {
      for (const snapshot of fixture.dependencyHealth) {
        byTargetId.set(snapshot.targetId, snapshot);
      }
    }
    const result = new Map<string, DependencyHealthSnapshot>();
    for (const dependency of dependencies) {
      const snapshot = byTargetId.get(dependency.targetId);
      if (snapshot) {
        result.set(dependency.targetId, snapshot);
      }
    }
    return result;
  }
}

export class DemoResilienceAnalyzerService implements ResilienceAnalyzer {
  async analyze(functionConfig: LambdaFunctionConfig): Promise<ResilienceAssessment> {
    const fixture = fixtureByArn(functionConfig.functionArn);
    return (
      fixture?.resilience ?? { functionArn: functionConfig.functionArn, implementedControls: [], missingControls: [] }
    );
  }
}
