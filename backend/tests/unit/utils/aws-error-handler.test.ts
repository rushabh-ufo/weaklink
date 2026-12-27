import { toNormalizedError } from '../../../src/utils/aws-error-handler';

describe('toNormalizedError', () => {
  it('maps throttling errors to HTTP 429', () => {
    const result = toNormalizedError({ name: 'ThrottlingException', message: 'slow down' });
    expect(result.statusCode).toBe(429);
  });

  it('maps not-found errors to HTTP 404', () => {
    const result = toNormalizedError({ name: 'ResourceNotFoundException', message: 'gone' });
    expect(result.statusCode).toBe(404);
  });

  it('maps unrecognized errors to HTTP 500', () => {
    const result = toNormalizedError(new Error('boom'));
    expect(result.statusCode).toBe(500);
  });
});
