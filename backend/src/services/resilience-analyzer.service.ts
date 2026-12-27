import { LambdaClient } from '@aws-sdk/client-lambda';
import { SQSClient } from '@aws-sdk/client-sqs';
import { SFNClient } from '@aws-sdk/client-sfn';
import { LambdaFunctionConfig } from '../models/lambda-function.model';
import { DependencyRecord } from '../models/dependency.model';
import { ResilienceAssessment, ResilienceControl } from '../models/resilience.model';
import {
  ResilienceControlDetector,
  ResilienceControlFinding,
  ResilienceDetectionContext,
} from './resilience/resilience-control-detector';
import { LambdaConfigControlsDetector } from './resilience/lambda-config-controls.detector';
import { LambdaAsyncInvokeControlsDetector } from './resilience/lambda-async-invoke-controls.detector';
import { EventSourceMappingControlsDetector } from './resilience/event-source-mapping-controls.detector';
import { EventBridgeControlsDetector } from './resilience/eventbridge-controls.detector';
import { SqsControlsDetector } from './resilience/sqs-controls.detector';
import { StepFunctionsControlsDetector } from './resilience/step-functions-controls.detector';
import { logger } from '../utils/logger';
import { targetEnvironmentCredentials } from '../utils/target-environment-credentials';

export type { ResilienceAssessment, ResilienceControl } from '../models/resilience.model';

/**
 * Detects existing resilience/protection mechanisms for a function — spec:
 * Lambda DLQ, Lambda destinations, SQS redrive policy, event source mapping
 * and EventBridge retry configuration, reserved concurrency, asynchronous
 * invocation configuration, and Step Functions retry/catch — via a modular
 * registry of `ResilienceControlDetector`s (see `./resilience/`). Adding a
 * new control means writing one new detector class and appending it below;
 * no other code changes.
 *
 * Produces `{ implementedControls, missingControls }` — a control that
 * doesn't apply to this function at all (e.g. DLQ for a purely
 * synchronous, API-Gateway-only function) appears in neither list, and a
 * control that couldn't be checked (a failed AWS call, insufficient
 * permissions) is likewise omitted rather than guessed at, consistent with
 * every other discovery module in this project (spec FR-OPS-4). This
 * assessment is the direct input to `RiskEngineService`.
 */
export class ResilienceAnalyzerService {
  private readonly detectors: ResilienceControlDetector[];

  /**
   * `region` (fifth parameter) selects which region every AWS SDK client
   * this instance constructs operates in — `AnalysisOrchestratorService`
   * constructs one instance per configured region (see
   * docs/analysis-orchestration.md). Ignored for any client explicitly
   * supplied (its region is already fixed), which is how every existing
   * test that injects mock clients keeps working unchanged.
   */
  constructor(
    lambdaClient?: LambdaClient,
    sqsClient?: SQSClient,
    sfnClient?: SFNClient,
    detectors?: ResilienceControlDetector[],
    region?: string,
  ) {
    const resolvedLambdaClient = lambdaClient ?? new LambdaClient({ region, credentials: targetEnvironmentCredentials() });
    const resolvedSqsClient = sqsClient ?? new SQSClient({ region, credentials: targetEnvironmentCredentials() });
    const resolvedSfnClient = sfnClient ?? new SFNClient({ region, credentials: targetEnvironmentCredentials() });
    this.detectors = detectors ?? [
      new LambdaConfigControlsDetector(),
      new LambdaAsyncInvokeControlsDetector(resolvedLambdaClient),
      new EventSourceMappingControlsDetector(),
      new EventBridgeControlsDetector(),
      new SqsControlsDetector(resolvedSqsClient),
      new StepFunctionsControlsDetector(resolvedSfnClient),
      // Add new resilience controls here — implement ResilienceControlDetector.
    ];
  }

  async analyze(functionConfig: LambdaFunctionConfig, dependencies: DependencyRecord[]): Promise<ResilienceAssessment> {
    const context: ResilienceDetectionContext = { functionConfig, dependencies };

    const perDetectorFindings = await Promise.all(
      this.detectors.map((detector) => this.safeDetect(detector, context)),
    );
    const findings = perDetectorFindings.flat();

    return {
      functionArn: functionConfig.functionArn,
      implementedControls: findings.filter((f) => f.implemented).map(this.toControl),
      missingControls: findings.filter((f) => !f.implemented).map(this.toControl),
    };
  }

  private async safeDetect(
    detector: ResilienceControlDetector,
    context: ResilienceDetectionContext,
  ): Promise<ResilienceControlFinding[]> {
    try {
      return await detector.detect(context);
    } catch (error) {
      // One detector failing (e.g. an unexpected AWS error) never blocks the others.
      logger.warn('Resilience control detector failed; continuing with remaining detectors', {
        detector: detector.constructor.name,
        functionArn: context.functionConfig.functionArn,
        error: error instanceof Error ? error.message : String(error),
      });
      return [];
    }
  }

  private toControl(finding: ResilienceControlFinding): ResilienceControl {
    return {
      category: finding.category,
      label: finding.label,
      scope: finding.scope,
      evidence: finding.evidence,
    };
  }
}
