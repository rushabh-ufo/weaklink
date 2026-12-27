import { parseNarrativeResponse } from '../../../../src/services/ai-risk-analysis/ai-risk-analysis-response.parser';

const FUNCTION_ARN = 'arn:aws:lambda:us-east-1:123456789012:function:order-processor';
const VALID_DEPENDENCY_IDS = ['arn:aws:sqs:us-east-1:123456789012:orders-queue'];

function validResponse(overrides: Record<string, unknown> = {}): string {
  return JSON.stringify({
    functionName: 'order-processor',
    summary: 'This function is risky because of X.',
    failureScenarios: [{ title: 'Messages lost', description: 'No DLQ configured.' }],
    recommendations: [
      {
        title: 'Add a DLQ',
        description: 'Configure a DLQ for the orders queue.',
        severity: 'HIGH',
        affectedDependency: 'arn:aws:sqs:us-east-1:123456789012:orders-queue',
        suggestedAWSService: 'AWS_LAMBDA_DESTINATIONS',
        reason: 'MISSING_DLQ contributed 8/8 points because no failure capture is configured.',
      },
    ],
    ...overrides,
  });
}

describe('parseNarrativeResponse', () => {
  it('parses a well-formed, grounded response', () => {
    const result = parseNarrativeResponse(validResponse(), FUNCTION_ARN, VALID_DEPENDENCY_IDS);

    expect(result.summary).toBe('This function is risky because of X.');
    expect(result.failureScenarios).toEqual([{ title: 'Messages lost', description: 'No DLQ configured.' }]);
    expect(result.recommendations).toHaveLength(1);
    expect(result.recommendations[0]).toEqual({
      title: 'Add a DLQ',
      description: 'Configure a DLQ for the orders queue.',
      severity: 'HIGH',
      affectedDependency: 'arn:aws:sqs:us-east-1:123456789012:orders-queue',
      suggestedAWSService: 'AWS_LAMBDA_DESTINATIONS',
      reason: 'MISSING_DLQ contributed 8/8 points because no failure capture is configured.',
    });
  });

  it('accepts the function\'s own ARN as a valid affectedDependency', () => {
    const response = validResponse({
      recommendations: [
        {
          title: 'Tune timeout',
          description: 'desc',
          severity: 'LOW',
          affectedDependency: FUNCTION_ARN,
          suggestedAWSService: 'AWS_LAMBDA_CONFIGURATION',
          reason: 'TIMEOUT_HYGIENE contributed points.',
        },
      ],
    });
    const result = parseNarrativeResponse(response, FUNCTION_ARN, VALID_DEPENDENCY_IDS);
    expect(result.recommendations[0].affectedDependency).toBe(FUNCTION_ARN);
  });

  it('strips a markdown code fence around the JSON', () => {
    const fenced = '```json\n' + validResponse() + '\n```';
    const result = parseNarrativeResponse(fenced, FUNCTION_ARN, VALID_DEPENDENCY_IDS);
    expect(result.summary).toBe('This function is risky because of X.');
  });

  it('throws on invalid JSON', () => {
    expect(() => parseNarrativeResponse('not json at all', FUNCTION_ARN, VALID_DEPENDENCY_IDS)).toThrow();
  });

  it('throws when summary is missing or empty', () => {
    expect(() => parseNarrativeResponse(validResponse({ summary: '' }), FUNCTION_ARN, VALID_DEPENDENCY_IDS)).toThrow();
    expect(() => parseNarrativeResponse(JSON.stringify({ recommendations: [] }), FUNCTION_ARN, VALID_DEPENDENCY_IDS)).toThrow();
  });

  it('ignores whatever the model sent for functionName (never trusted, always overwritten by the caller)', () => {
    const response = validResponse({ functionName: 'totally-wrong-name' });
    const result = parseNarrativeResponse(response, FUNCTION_ARN, VALID_DEPENDENCY_IDS);
    expect(result).not.toHaveProperty('functionName');
  });

  it('drops a recommendation with an unknown/hallucinated severity', () => {
    const response = validResponse({
      recommendations: [
        {
          title: 'Bad',
          description: 'desc',
          severity: 'SUPER_CRITICAL',
          affectedDependency: FUNCTION_ARN,
          suggestedAWSService: 'APPLICATION_CODE',
          reason: 'reason',
        },
      ],
    });
    expect(() => parseNarrativeResponse(response, FUNCTION_ARN, VALID_DEPENDENCY_IDS)).toThrow(
      /no usable, valid recommendations/,
    );
  });

  it('drops a recommendation with an unknown/hallucinated suggestedAWSService', () => {
    const response = validResponse({
      recommendations: [
        {
          title: 'Bad',
          description: 'desc',
          severity: 'HIGH',
          affectedDependency: FUNCTION_ARN,
          suggestedAWSService: 'AMAZON_KUBERNETES_SERVICE',
          reason: 'reason',
        },
      ],
    });
    expect(() => parseNarrativeResponse(response, FUNCTION_ARN, VALID_DEPENDENCY_IDS)).toThrow();
  });

  it('drops a recommendation whose affectedDependency is neither a known dependency nor the function itself', () => {
    const response = validResponse({
      recommendations: [
        {
          title: 'Bad',
          description: 'desc',
          severity: 'HIGH',
          affectedDependency: 'arn:aws:sqs:us-east-1:123456789012:invented-queue',
          suggestedAWSService: 'AMAZON_SQS',
          reason: 'reason',
        },
      ],
    });
    expect(() => parseNarrativeResponse(response, FUNCTION_ARN, VALID_DEPENDENCY_IDS)).toThrow();
  });

  it('drops a recommendation missing any of the required fields', () => {
    const response = validResponse({
      recommendations: [
        {
          title: 'Missing reason',
          description: 'desc',
          severity: 'HIGH',
          affectedDependency: FUNCTION_ARN,
          suggestedAWSService: 'APPLICATION_CODE',
          // reason omitted
        },
      ],
    });
    expect(() => parseNarrativeResponse(response, FUNCTION_ARN, VALID_DEPENDENCY_IDS)).toThrow();
  });

  it('keeps other valid recommendations when only some are malformed', () => {
    const response = validResponse({
      recommendations: [
        { title: 'Bad', description: 'd', severity: 'NOT_REAL', affectedDependency: FUNCTION_ARN, suggestedAWSService: 'APPLICATION_CODE', reason: 'r' },
        {
          title: 'Good',
          description: 'd',
          severity: 'LOW',
          affectedDependency: FUNCTION_ARN,
          suggestedAWSService: 'AMAZON_CLOUDWATCH',
          reason: 'r',
        },
      ],
    });
    const result = parseNarrativeResponse(response, FUNCTION_ARN, VALID_DEPENDENCY_IDS);
    expect(result.recommendations).toHaveLength(1);
    expect(result.recommendations[0].title).toBe('Good');
  });

  it('drops a failure scenario missing a title or description, without failing the whole response', () => {
    const response = validResponse({
      failureScenarios: [{ title: '', description: 'x' }],
    });
    const result = parseNarrativeResponse(response, FUNCTION_ARN, VALID_DEPENDENCY_IDS);
    expect(result.failureScenarios).toHaveLength(0);
  });

  it('defaults failureScenarios to an empty array when absent', () => {
    const response = JSON.stringify({
      functionName: 'order-processor',
      summary: 'summary',
      recommendations: [
        {
          title: 'Good',
          description: 'd',
          severity: 'LOW',
          affectedDependency: FUNCTION_ARN,
          suggestedAWSService: 'APPLICATION_CODE',
          reason: 'r',
        },
      ],
    });
    const result = parseNarrativeResponse(response, FUNCTION_ARN, VALID_DEPENDENCY_IDS);
    expect(result.failureScenarios).toEqual([]);
  });
});
