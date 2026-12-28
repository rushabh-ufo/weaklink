import { LambdaFunctionConfig } from '../models/lambda-function.model';
import { DependencyRecord } from '../models/dependency.model';
import { DependencyHealthSnapshot } from '../models/dependency-health.model';
import { ResilienceAssessment } from '../models/resilience.model';
import { RiskScoreResult } from '../models/risk-result.model';
import { AiRiskAnalysisResult } from '../models/ai-risk-analysis.model';
import { FunctionMetricsSummary } from './cloudwatch.service';
import { logger } from '../utils/logger';
import { AiRiskAnalysisContext } from './ai-risk-analysis/ai-risk-analysis-context';
import { buildNarrativePrompt } from './ai-risk-analysis/ai-risk-analysis-prompt.builder';
import { parseNarrativeResponse, ParsedNarrativeAnalysis } from './ai-risk-analysis/ai-risk-analysis-response.parser';
import { buildTemplateAnalysis } from './ai-risk-analysis/ai-risk-analysis-template.generator';
import { sortRecommendationsBySeverity } from './ai-risk-analysis/recommendation-prioritizer';
import { NarrativeModelClient } from './ai-risk-analysis/bedrock-narrative.client';

export type { NarrativeModelClient } from './ai-risk-analysis/bedrock-narrative.client';

/**
 * The AI-assisted risk-analysis component (docs/design/DESIGN.md §8 "Narrative
 * Generator"). Takes the already-final output of `RiskEngineService` —
 * `overallRiskScore`, `riskLevel`, and `factorBreakdown` are locked before
 * this runs and are never recomputed here, only echoed and explained — and
 * produces a structured, validated analysis: a plain-language `summary`,
 * likely `failureScenarios`, and a set of architecture-specific
 * `recommendations` (see `models/ai-risk-analysis.model.ts` for the exact
 * schema and docs/ai-risk-analysis.md for the full design).
 *
 * The model is required to respond with JSON matching that schema.
 * `ai-risk-analysis-response.parser.ts` validates every field before this
 * service returns anything to the application — an unusable field is
 * dropped, and a response that is malformed or unusable as a whole (bad
 * JSON, missing summary, zero valid recommendations) is never returned to
 * the caller: this service instead falls back to a fully deterministic,
 * rule-based analysis grounded in the same inputs
 * (`ai-risk-analysis-template.generator.ts`). Enrichment only, never a
 * dependency of the scan succeeding — the scan is never blocked or failed
 * by this step (spec FR-OPS-4, docs/design/DESIGN.md §8's fallback rule).
 */
export class AiRiskAnalysisService {
  constructor(
    private readonly modelClient?: NarrativeModelClient,
    private readonly modelId?: string,
  ) {}

  async analyze(
    functionConfig: LambdaFunctionConfig,
    dependencies: DependencyRecord[],
    metrics: FunctionMetricsSummary,
    dependencyHealth: DependencyHealthSnapshot[],
    resilience: ResilienceAssessment,
    risk: Readonly<RiskScoreResult>,
  ): Promise<AiRiskAnalysisResult> {
    const ctx: AiRiskAnalysisContext = { functionConfig, dependencies, metrics, dependencyHealth, resilience, risk };

    if (!this.modelClient) {
      return this.finalize(ctx, buildTemplateAnalysis(ctx), 'template');
    }

    try {
      const prompt = buildNarrativePrompt(ctx);
      const raw = await this.modelClient.generate(prompt);
      const dependencyTargetIds = dependencies.map((d) => d.targetId);
      const parsed = parseNarrativeResponse(raw, functionConfig.functionArn, dependencyTargetIds);
      return this.finalize(ctx, parsed, 'bedrock');
    } catch (error) {
      logger.warn('AI narrative generation unavailable or invalid; falling back to deterministic template', {
        functionArn: risk.functionArn,
        reason: (error as Error).message,
      });
      return this.finalize(ctx, buildTemplateAnalysis(ctx), 'template');
    }
  }

  private finalize(
    ctx: AiRiskAnalysisContext,
    analysis: ParsedNarrativeAnalysis,
    source: 'bedrock' | 'template',
  ): AiRiskAnalysisResult {
    const { risk, functionConfig } = ctx;
    return {
      functionArn: risk.functionArn,
      functionName: functionConfig.functionName,
      scoringModelVersion: risk.scoringModelVersion,
      overallRiskScore: risk.overallRiskScore,
      riskLevel: risk.riskLevel,
      summary: analysis.summary,
      failureScenarios: analysis.failureScenarios,
      recommendations: sortRecommendationsBySeverity(analysis.recommendations),
      narrativeSource: source,
      ...(source === 'bedrock' && this.modelId ? { modelId: this.modelId } : {}),
      generatedAt: new Date().toISOString(),
    };
  }
}
