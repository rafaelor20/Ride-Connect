import { createClient, RedisClientType } from 'redis';
import crypto from 'crypto';

type CacheStats = {
  hits: number;
  misses: number;
  sets: number;
  invalidations: number;
  stampedeCoalesced: number;
  errors: number;
};

let client: RedisClientType | null = null;
let isConnected = false;

const inFlight = new Map<string, Promise<string>>();

const stats: CacheStats = {
  hits: 0,
  misses: 0,
  sets: 0,
  invalidations: 0,
  stampedeCoalesced: 0,
  errors: 0,
};

export function isCacheEnabled(): boolean {
  if (process.env.NODE_ENV === 'test' && process.env.CACHE_ENABLED !== 'true') {
    return false;
  }
  return (process.env.CACHE_ENABLED || 'true').toLowerCase() !== 'false';
}

export function isStampedeProtectionEnabled(): boolean {
  return (process.env.CACHE_STAMPEDE_PROTECTION || 'true').toLowerCase() !== 'false';
}

export async function connectCache(): Promise<void> {
  if (!isCacheEnabled() || client) return;

  const url = process.env.REDIS_URL || 'redis://redis:6379';
  const redisClient = createClient({
    url,
    socket: {
      connectTimeout: 1500,
      reconnectStrategy: (retries) => Math.min(retries * 200, 3000),
    },
  }) as RedisClientType;

  redisClient.on('ready', () => {
    isConnected = true;
  });

  redisClient.on('end', () => {
    isConnected = false;
  });

  redisClient.on('error', () => {
    isConnected = false;
    stats.errors += 1;
  });

  client = redisClient;

  try {
    await redisClient.connect();
    isConnected = true;
  } catch {
    isConnected = false;
    stats.errors += 1;
  }
}

export async function disconnectCache(): Promise<void> {
  if (!client) return;
  try {
    if (client.isOpen) {
      await client.quit();
    }
  } catch {
    try {
      await client.disconnect();
    } catch {
      // ignore disconnect errors during shutdown
    }
  } finally {
    client = null;
    isConnected = false;
    inFlight.clear();
  }
}

export function isCacheReady(): boolean {
  return isCacheEnabled() && isConnected && Boolean(client?.isReady);
}

export function hashKeyPart(value: string): string {
  return crypto.createHash('sha256').update(value).digest('hex').slice(0, 24);
}

export async function cacheGetRaw(key: string): Promise<string | null> {
  if (!isCacheReady() || !client) return null;
  try {
    const val = await client.get(key);
    if (val !== null) {
      stats.hits += 1;
      return val;
    }
    stats.misses += 1;
    return null;
  } catch {
    stats.errors += 1;
    return null;
  }
}

export async function cacheSetRaw(key: string, value: string, ttlSeconds: number): Promise<void> {
  if (!isCacheReady() || !client) return;
  try {
    await client.setEx(key, ttlSeconds, value);
    stats.sets += 1;
  } catch {
    stats.errors += 1;
  }
}

export async function cacheDel(key: string): Promise<void> {
  if (!isCacheReady() || !client) return;
  try {
    await client.del(key);
    stats.invalidations += 1;
  } catch {
    stats.errors += 1;
  }
}

export async function getNamespaceVersion(namespaceKey: string): Promise<string> {
  if (!isCacheReady() || !client) return '0';
  try {
    const ver = await client.get(namespaceKey);
    return ver || '0';
  } catch {
    stats.errors += 1;
    return '0';
  }
}

export async function bumpNamespaceVersion(namespaceKey: string): Promise<void> {
  if (!isCacheReady() || !client) return;
  try {
    await client.incr(namespaceKey);
    stats.invalidations += 1;
  } catch {
    stats.errors += 1;
  }
}

/**
 * Cache-aside with optional single-flight stampede protection.
 * Returns pre-serialized JSON string so callers can avoid double JSON.stringify/JSON.parse.
 */
export async function getOrSetRaw(
  key: string,
  ttlSeconds: number,
  loader: () => Promise<string>,
): Promise<{ value: string; cacheStatus: 'HIT' | 'MISS' | 'BYPASS' | 'COALESCED' }> {
  if (!isCacheReady()) {
    const value = await loader();
    return { value, cacheStatus: 'BYPASS' };
  }

  const cached = await cacheGetRaw(key);
  if (cached !== null) {
    return { value: cached, cacheStatus: 'HIT' };
  }

  if (isStampedeProtectionEnabled()) {
    const existing = inFlight.get(key);
    if (existing) {
      stats.stampedeCoalesced += 1;
      const value = await existing;
      return { value, cacheStatus: 'COALESCED' };
    }
  }

  const promise = (async () => {
    const value = await loader();
    await cacheSetRaw(key, value, ttlSeconds);
    return value;
  })();

  if (isStampedeProtectionEnabled()) {
    inFlight.set(key, promise);
  }

  try {
    const value = await promise;
    return { value, cacheStatus: 'MISS' };
  } finally {
    inFlight.delete(key);
  }
}

export async function getOrSetJson<T>(
  key: string,
  ttlSeconds: number,
  loader: () => Promise<T>,
): Promise<{ value: T; cacheStatus: 'HIT' | 'MISS' | 'BYPASS' | 'COALESCED' }> {
  if (!isCacheReady()) {
    const value = await loader();
    return { value, cacheStatus: 'BYPASS' };
  }

  const result = await getOrSetRaw(key, ttlSeconds, async () => JSON.stringify(await loader()));
  return {
    value: JSON.parse(result.value) as T,
    cacheStatus: result.cacheStatus,
  };
}

export async function flushCache(): Promise<void> {
  if (!isCacheReady() || !client) return;
  try {
    await client.flushDb();
  } catch {
    stats.errors += 1;
  }
}

export function resetCacheStats(): void {
  stats.hits = 0;
  stats.misses = 0;
  stats.sets = 0;
  stats.invalidations = 0;
  stats.stampedeCoalesced = 0;
  stats.errors = 0;
}

export function getCacheMetrics() {
  const totalLookups = stats.hits + stats.misses;
  const hitRatio = totalLookups > 0 ? Number(((stats.hits / totalLookups) * 100).toFixed(2)) : 0;
  return {
    enabled: isCacheEnabled(),
    connected: isCacheReady(),
    stampedeProtection: isStampedeProtectionEnabled(),
    inFlightKeys: inFlight.size,
    ...stats,
    totalLookups,
    hitRatioPercent: hitRatio,
  };
}

const cacheService = {
  connectCache,
  disconnectCache,
  isCacheEnabled,
  isCacheReady,
  hashKeyPart,
  cacheGetRaw,
  cacheSetRaw,
  cacheDel,
  getNamespaceVersion,
  bumpNamespaceVersion,
  getOrSetRaw,
  getOrSetJson,
  flushCache,
  resetCacheStats,
  getCacheMetrics,
};

export default cacheService;
