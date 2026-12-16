import cacheService from '@/services/cache-service';

describe('cacheService unit tests (fallback & metrics when Redis disabled)', () => {
  const originalCacheEnabled = process.env.CACHE_ENABLED;

  beforeEach(() => {
    process.env.CACHE_ENABLED = 'false';
    cacheService.resetCacheStats();
  });

  afterAll(() => {
    process.env.CACHE_ENABLED = originalCacheEnabled;
  });

  it('bypasses cache transparently when CACHE_ENABLED=false', async () => {
    let calls = 0;
    const loader = async () => {
      calls += 1;
      return JSON.stringify({ ok: true, calls });
    };

    const first = await cacheService.getOrSetRaw('test:key', 60, loader);
    const second = await cacheService.getOrSetRaw('test:key', 60, loader);

    expect(first.cacheStatus).toBe('BYPASS');
    expect(second.cacheStatus).toBe('BYPASS');
    expect(calls).toBe(2);
  });

  it('produces deterministic short hashes for cache key normalization', () => {
    const h1 = cacheService.hashKeyPart('Av. Paulista, 1000|Parque Ibirapuera');
    const h2 = cacheService.hashKeyPart('Av. Paulista, 1000|Parque Ibirapuera');
    const h3 = cacheService.hashKeyPart('Other Route');

    expect(h1).toBe(h2);
    expect(h1).not.toBe(h3);
    expect(h1).toHaveLength(24);
  });

  it('tracks cache metrics shape accurately', () => {
    const metrics = cacheService.getCacheMetrics();
    expect(metrics).toEqual(
      expect.objectContaining({
        enabled: false,
        connected: false,
        hits: 0,
        misses: 0,
        stampedeCoalesced: 0,
        hitRatioPercent: 0,
      }),
    );
  });
});
