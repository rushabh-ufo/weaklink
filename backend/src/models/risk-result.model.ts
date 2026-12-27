import { RiskFactorId } from './risk-scoring-config.model';
import { ResilienceAssessment } from './resilience.model';

export type RiskTier = 'LOW' | 'MEDIUM' | 'HIGH' | 'CRITICAL';

export interface RiskFactor {
  factor: RiskFactorId;
  /** The measured input this factor is based on (e.g. an error rate percent, a dependency count, a boolean). */
  rawValue: string | number | boolean;
  /** This factor's ceiling per the current scoring model — included so a `weightedContribution` of 0 is visibly "not a problem" rather than "not evaluated". */
  maxContribution: number;
  weightedContribution: number;
  explanation: string;
}

export interface RiskScoreResult {
  functionArn: string;
  overallRiskScore: number;
  riskLevel: RiskTier;
  scoringModelVersion: string;
  factorBreakdown: RiskFactor[];
  /** The resilience controls detected on this function that fed into the factors above. */
  resilienceMechanisms: ResilienceAssessment;
}

export type RecommendationType =
  | 'ADD_RETRY_BACKOFF'
  | 'ADD_DLQ'
  | 'ADD_FALLBACK'
  | 'ADD_CIRCUIT_BREAKER'
  | 'DECOUPLE_ASYNC'
  | 'RIGHT_SIZE_TIMEOUT_MEMORY'
  | 'SET_RESERVED_CONCURRENCY'
  | 'REDUCE_VPC_EXPOSURE';

export interface Recommendation {
  type: RecommendationType;
  priority: number;
  addressesFactors: string[];
  description: string;
}
