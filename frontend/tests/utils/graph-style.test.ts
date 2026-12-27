import { describe, expect, it } from 'vitest';
import { serviceStyle } from '../../src/utils/graph-style';

describe('serviceStyle', () => {
  it('gives each of the 7 explicitly called-out services a distinct color and abbreviation', () => {
    const types = ['S3', 'DYNAMODB', 'SQS', 'SNS', 'EVENTBRIDGE', 'API_GATEWAY', 'STEP_FUNCTIONS'] as const;
    const styles = types.map((t) => serviceStyle(t));

    expect(new Set(styles.map((s) => s.color)).size).toBe(types.length);
    expect(new Set(styles.map((s) => s.abbr)).size).toBe(types.length);
  });

  it('falls back to a shared neutral style for an unlisted or undefined service type', () => {
    expect(serviceStyle(undefined)).toEqual(serviceStyle('OTHER'));
  });
});
