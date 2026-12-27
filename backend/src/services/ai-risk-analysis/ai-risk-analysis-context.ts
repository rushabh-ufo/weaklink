import { LambdaFunctionConfig } from '../../models/lambda-function.model';
import { DependencyRecord } from '../../models/dependency.model';
import { DependencyHealthSnapshot } from '../../models/dependency-health.model';
import { ResilienceAssessment } from '../../models/resilience.model';
import { RiskScoreResult } from '../../models/risk-result.model';
import { FunctionMetricsSummary } from '../cloudwatch.service';

/**
 * Everything the AI risk-analysis component is allowed to look at for one
 * function. `risk` is the already-finalized, locked output of
 * `RiskEngineService.score()` — it is read here for grounding/explanation
 * only; nothing in this package may write back into it.
 */
export interface AiRiskAnalysisContext {
  functionConfig: LambdaFunctionConfig;
  dependencies: DependencyRecord[];
  metrics: FunctionMetricsSummary;
  dependencyHealth: DependencyHealthSnapshot[];
  resilience: ResilienceAssessment;
  risk: Readonly<RiskScoreResult>;
}
