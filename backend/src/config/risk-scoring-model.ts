import { RiskScoringModel } from '../models/risk-scoring-config.model';

/**
 * The currently-effective risk scoring model. Full rationale for every
 * weight, threshold, and formula lives in docs/risk-scoring.md — this file
 * is the machine-readable, executable form of that design, kept in one
 * place and versioned so a future change to any number here is a deliberate,
 * reviewable edit (spec FR-RISK-2, FR-RISK-5).
 *
 * Every `maxContribution` (or tier's `contribution`) across all 12 factors
 * sums to exactly 100 — see docs/risk-scoring.md "Why the weights sum the
 * way they do" — enforced by a unit test
 * (tests/unit/config/risk-scoring-model.test.ts) so an edit that breaks the
 * invariant fails CI rather than silently drifting.
 */
export const RISK_SCORING_MODEL_V1: RiskScoringModel = {
  version: '1.0.0',
  effectiveFrom: '2026-09-03',
  weights: {
    errorRate: {
      maxContribution: 15,
      saturationPercent: 20,
    },
    throttleRate: {
      maxContribution: 10,
      saturationPercent: 20,
    },
    dependencyCount: {
      maxContribution: 8,
      pointsPerDependency: 1,
    },
    synchronousDependencyRatio: {
      maxContribution: 10,
    },
    dependencyHealth: {
      maxContribution: 10,
      pointsPerUnhealthyDependency: 3,
      unhealthyThresholds: {
        ApproximateNumberOfMessagesVisible: 1000,
        ApproximateAgeOfOldestMessage: 300,
        ThrottledRequests: 1,
        SystemErrors: 1,
        '5XXError': 1,
        Errors: 1,
        Throttles: 1,
        ExecutionsFailed: 1,
        ExecutionsTimedOut: 1,
      },
    },
    missingDlq: {
      maxContribution: 8,
    },
    missingRetryConfig: {
      maxContribution: 6,
    },
    timeoutHygiene: {
      atPlatformMaxPenalty: 5,
      atUnmodifiedDefaultPenalty: 3,
      platformMaxTimeoutSeconds: 900,
      defaultTimeoutSeconds: 3,
    },
    durationTimeoutRatio: {
      maxContribution: 10,
      rampStartRatio: 0.5,
      rampEndRatio: 1.0,
    },
    directServiceCoupling: {
      maxContribution: 6,
      pointsPerDependency: 2,
      targetTypes: ['DYNAMODB', 'S3', 'SECRETS_MANAGER', 'SSM_PARAMETER'],
    },
    highFanOut: {
      tiers: [
        { minDependencyCount: 9, contribution: 7 },
        { minDependencyCount: 6, contribution: 4 },
        { minDependencyCount: 0, contribution: 0 },
      ],
    },
    singlePointOfFailure: {
      maxContribution: 5,
    },
  },
  tierThresholds: [
    { tier: 'LOW', minScore: 0, maxScore: 29 },
    { tier: 'MEDIUM', minScore: 30, maxScore: 49 },
    { tier: 'HIGH', minScore: 50, maxScore: 74 },
    { tier: 'CRITICAL', minScore: 75, maxScore: 100 },
  ],
};
