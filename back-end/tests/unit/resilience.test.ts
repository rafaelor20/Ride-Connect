import { CircuitBreaker, CircuitOpenError, isDatabaseUnavailableError, withRetryBackoff } from '@/utils/resilience';

describe('Stage 7 — Resilience Primitives (CircuitBreaker, Retry/Backoff, DB Error Detection)', () => {
  it('transitions CircuitBreaker CLOSED -> OPEN -> HALF_OPEN -> CLOSED cleanly', async () => {
    const cb = new CircuitBreaker({ name: 'test-svc', failureThreshold: 2, cooldownMs: 40 });
    expect(cb.getState()).toBe('CLOSED');

    await expect(cb.execute(() => Promise.reject(new Error('fail-1')))).rejects.toThrow('fail-1');
    expect(cb.getState()).toBe('CLOSED');

    await expect(cb.execute(() => Promise.reject(new Error('fail-2')))).rejects.toThrow('fail-2');
    expect(cb.getState()).toBe('OPEN');

    // Short-circuits immediately while OPEN
    const fn = jest.fn();
    await expect(cb.execute(fn)).rejects.toThrow(CircuitOpenError);
    expect(fn).not.toHaveBeenCalled();
    expect(cb.getMetrics().shortCircuits).toBe(1);

    // Wait for cooldown -> HALF_OPEN -> probe succeeds -> CLOSED
    await new Promise((r) => setTimeout(r, 50));
    expect(cb.getState()).toBe('HALF_OPEN');

    const ok = await cb.execute(async () => 'recovered');
    expect(ok).toBe('recovered');
    expect(cb.getState()).toBe('CLOSED');
    expect(cb.getMetrics().trips).toBe(1);
  });

  it('re-opens CircuitBreaker if HALF_OPEN probe fails', async () => {
    const cb = new CircuitBreaker({ name: 'test-reopen', failureThreshold: 1, cooldownMs: 30 });
    await expect(cb.execute(() => Promise.reject(new Error('boom')))).rejects.toThrow('boom');
    expect(cb.getState()).toBe('OPEN');

    await new Promise((r) => setTimeout(r, 40));
    expect(cb.getState()).toBe('HALF_OPEN');

    await expect(cb.execute(() => Promise.reject(new Error('still-down')))).rejects.toThrow('still-down');
    expect(cb.getState()).toBe('OPEN');
  });

  it('retries transient errors with exponential backoff and stops on non-retryable 4xx errors', async () => {
    let attempts = 0;
    const result = await withRetryBackoff(
      async () => {
        attempts += 1;
        if (attempts < 3) {
          const err = new Error('timeout') as Error & { code?: string };
          err.code = 'ETIMEDOUT';
          throw err;
        }
        return 'ok-after-retries';
      },
      { maxRetries: 3, baseDelayMs: 10, maxDelayMs: 50 },
    );

    expect(result).toBe('ok-after-retries');
    expect(attempts).toBe(3);

    // Non-transient 400 error must NOT be retried
    let badReqAttempts = 0;
    await expect(
      withRetryBackoff(
        async () => {
          badReqAttempts += 1;
          const err = new Error('bad request') as Error & { response?: { status: number } };
          err.response = { status: 400 };
          throw err;
        },
        { maxRetries: 3, baseDelayMs: 10 },
      ),
    ).rejects.toThrow('bad request');
    expect(badReqAttempts).toBe(1);
  });

  it('detects Prisma database unavailability errors accurately', () => {
    expect(isDatabaseUnavailableError({ code: 'P1001', message: "Can't reach database server" })).toBe(true);
    expect(isDatabaseUnavailableError({ code: 'P2024', message: 'Timed out fetching a new connection' })).toBe(true);
    expect(isDatabaseUnavailableError({ name: 'PrismaClientInitializationError', message: 'init failed' })).toBe(true);
    expect(isDatabaseUnavailableError({ code: 'P2002', message: 'Unique constraint failed' })).toBe(false);
    expect(isDatabaseUnavailableError(new Error('Invalid customer ID'))).toBe(false);
  });
});
