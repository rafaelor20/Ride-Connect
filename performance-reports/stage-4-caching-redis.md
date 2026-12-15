# Stage 4 — Caching & Query Reduction (Redis & Cache Strategies)

> **Scope:** Experimental implementation of Redis 7 cache-aside with pre-serialized JSON storage, O(1) version-based invalidation, single-flight cache-stampede protection, live hit-ratio instrumentation, and direct Before/After benchmarking against PostgreSQL without cache.

---

## 1. Cache Opportunity Analysis

From Stages 1–3, four hot read paths repeated identical queries across requests and consumed **>60% of Node.js CPU** (Prisma hydration + `JSON.stringify` + GC) and **>80% of PostgreSQL read load**:

| Endpoint / Operation | Repeated Query Pattern | Volatility | Cache Strategy | TTL | Invalidation Strategy |
| --- | --- | --- | --- | ---: | --- |
| `authenticateToken` (every `/ride/*`) | `Session` lookup by JWT token | Very low | Cache-Aside (`session:<sha256>`) | 300s | TTL expiration (stateless JWT verified first) |
| `POST /api/ride/estimate` (route) | External Nominatim + OSRM / Google Maps | Low | Cache-Aside (`route:estimate:<hash>`) + Single-Flight | 600s | TTL expiration |
| `POST /api/ride/estimate` (drivers) | `Driver` + `Review` catalog by `minKm` | Low | Cache-Aside (`drivers:reviews:maxKm:<km>`) + Single-Flight | 120s | TTL expiration |
| `GET /api/ride` & `?driver_id=` | Customer ride history (350–750 KB JSON) | Medium (changes on `confirm`) | **Pre-serialized JSON** Cache-Aside + Single-Flight (`rides:c<id>:v<ver>:<scope>:<filter>`) | 60s | **Immediate O(1) version bump** (`INCR rides:ver:<customerId>`) on `PATCH /api/ride/confirm` |
| `checkCustomerExists` | `Customer` PK existence check | Very low | Cache-Aside (`customer:exists:<id>`) | 300s | TTL expiration |

### Architecture Implemented
- **Redis Container (`docker-compose.yml`):** `redis:7-alpine` with `--maxmemory 256mb --maxmemory-policy allkeys-lru --save ""` (pure in-memory ephemeral cache).
- **Cache Service (`back-end/src/services/cache-service/index.ts`):**
  - Graceful bypass whenever `CACHE_ENABLED=false` or Redis is temporarily unreachable (never crashes requests).
  - **Pre-serialized JSON (`getOrSetRaw`):** Stores `JSON.stringify({ rides })` directly in Redis and serves `res.type('application/json').send(rawJson)`—bypassing PostgreSQL, Prisma hydration, `DateTime` allocation, `JSON.stringify`, and V8 GC simultaneously.
  - **Single-Flight Stampede Protection (`inFlight` Promise coalescing):** Coalesces concurrent misses on the same cold key into a single backend/DB execution.
  - **Observability:** `GET /api/metrics/cache` reports live `hits`, `misses`, `sets`, `invalidations`, `stampedeCoalesced`, `errors`, and `hitRatioPercent`; `X-Cache` response header emits `HIT`, `MISS`, `COALESCED`, or `BYPASS`.

---

## 2. Experiment 4A: PostgreSQL Without Cache vs Redis Cache-Aside

Using the exact same backend binary, we toggled `CACHE_ENABLED=false` vs `CACHE_ENABLED=true` and ran identical k6 workloads:

### 2.1 Endpoint-Focused Throughput & Latency (25 VUs, 12s)

| Workload (25 VUs) | Mode | Throughput (req/s) | p50 (ms) | p95 (ms) | p99 (ms) | Hit Ratio |
| --- | --- | ---: | ---: | ---: | ---: | ---: |
| `GET /api/ride` (~750 KB JSON) | PostgreSQL Only (`CACHE_ENABLED=false`) | 31.26 | 739.17 | 940.00 | 1,350.00 | 0% |
| `GET /api/ride` (~750 KB JSON) | **Redis Cache-Aside** | **167.79 (+437% / 5.4x)** | **144.24 (-80.5%)** | **160.68 (-82.9%)** | **173.38 (-87.2%)** | **99.86%** |
| `POST /api/ride/estimate` | PostgreSQL + OSRM Only | 83.72 | 236.92 | 305.53 | 1,850.00 | 0% |
| `POST /api/ride/estimate` | **Redis Cache-Aside** | **675.58 (+707% / 8.1x)** | **35.31 (-85.1%)** | **41.97 (-86.3%)** | **51.29 (-97.2%)** | **99.96%** |

```mermaid
xychart-beta
    title "Throughput Comparison: No-Cache vs Redis Cache-Aside (25 VUs, req/s)"
    x-axis ["GET /ride (No Cache)", "GET /ride (Redis)", "POST /estimate (No Cache)", "POST /estimate (Redis)"]
    y-axis "Requests / sec" 0 --> 700
    bar [31.26, 167.79, 83.72, 675.58]
```

### 2.2 Mixed Baseline Workload (15 VUs, 35s — Including 12% Writes & 10% Sign-In)

| Metric | PostgreSQL Only (`CACHE_ENABLED=false`) | Redis Cache-Aside (`CACHE_ENABLED=true`) | Improvement |
| --- | ---: | ---: | ---: |
| **Throughput** | 55.43 req/s (1,965 reqs) | **92.74 req/s (3,293 reqs)** | **+67.3%** |
| **Overall p50 / p95 / p99** | 151.43 / 469.31 / 814.04 ms | **41.47 / 260.93 / 311.82 ms** | **-72.6% / -44.4% / -61.7%** |
| `POST /api/ride/estimate` p95 / p99 | 830.83 / 1,280 ms | **81.15 / 122.67 ms** | **-90.2% / -90.4%** |
| `GET /api/ride` p95 / p99 | 323.09 / 409.78 ms | **233.91 / 298.65 ms** | **-27.6% / -27.1%** |
| `PATCH /api/ride/confirm` p95 | 164.25 ms | **104.23 ms** | **-36.5%** |
| `GET /api/health` p95 | 103.45 ms | **37.65 ms** | **-63.6%** |
| **PostgreSQL SQL Calls / HTTP Req** | 6.47 calls/req (`12,723` calls) | **3.39 calls/req (`11,162` calls)** | **-47.6% DB calls/req** |
| **PostgreSQL Total SQL Time** | 6,197.54 ms | **3,737.69 ms** | **-39.7% (serving +67.6% more traffic)** |
| **Node Event Loop Delay p99 / max** | 131.79 / 659.55 ms | **66.81 / 175.11 ms** | **-49.3% / -73.4%** |
| **Node Heap Used** | 102.27 MiB | **52.94 MiB** | **-48.2% memory** |
| **Cache Hit Ratio (Mixed)** | N/A | **80.61%** (`5,829` hits, `1,402` misses, `414` invalidations, `580` coalesced) | — |

---

## 3. Experiment 4B: Cold Cache Miss vs Warm Cache Hit

Measuring single-request round-trip latency immediately after `FLUSHDB` (cold miss) followed by a warm request (cache hit):

| Endpoint | Cold Miss (`X-Cache: MISS`) | Warm Hit (`X-Cache: HIT`) | Speedup |
| --- | ---: | ---: | ---: |
| `GET /api/ride` | 127.30 ms | **10.62 ms** | **12.0x faster** |
| `GET /api/ride?driver_id=1` | 112.85 ms | **11.75 ms** | **9.6x faster** |
| `POST /api/ride/estimate` | 828.34 ms | **11.73 ms** | **70.6x faster** |

---

## 4. Experiment 4C: Avoiding Stale Data (TTL & Version-Bump Invalidation)

To prevent stale ride history after booking a ride without executing expensive Redis `KEYS`/`SCAN` wildcard deletions across filter combinations (`driver_id`, `date`, `start_date`, `end_date`, `limit`, `offset`), every customer history key embeds a monotonic namespace counter (`rides:ver:<customerId>`). On `PATCH /api/ride/confirm`, `INCR rides:ver:<customerId>` invalidates **all** cached views for that customer in `O(1)`.

**Observed Verification Trace:**
```text
1. GET /api/ride             -> count=2379 | X-Cache: HIT
2. PATCH /api/ride/confirm   -> 200 OK (bumps rides:ver:1 via INCR)
3. GET /api/ride (immediate) -> count=2380 | X-Cache: MISS   (fresh data immediately visible!)
4. GET /api/ride (next)      -> count=2380 | X-Cache: HIT    (re-cached cleanly)
```
Old version keys expire automatically via their 60s TTL and `allkeys-lru` eviction policy.

---

## 5. Experiment 4D: Cache Stampede (50 Simultaneous Cold Requests)

After flushing Redis and warming only the session key, we fired **50 simultaneous requests** to `GET /api/ride` (`~750 KB` cold payload) with `CACHE_STAMPEDE_PROTECTION=false` vs `CACHE_STAMPEDE_PROTECTION=true`:

| Metric (50 Concurrent Cold Requests) | Without Stampede Protection | With Single-Flight Protection | Improvement |
| --- | ---: | ---: | ---: |
| `X-Cache` Distribution | `50 MISS` | **`1 MISS`, `49 COALESCED`** | **98% coalesced** |
| PostgreSQL `Ride` SELECT Queries Executed | **50 queries** (`265.07 ms` SQL) | **1 query (`3.69 ms` SQL)** | **-98% DB load (-98.6% SQL time)** |
| Redis `SETEX` Writes | 50 redundant overwrites | **1 write** | **-98% cache writes** |
| Median Client Latency | 2,052.2 ms | **240.3 ms** | **8.5x faster (-88.3%)** |
| `p95` Client Latency | **2,160.9 ms** | **255.6 ms** | **8.5x faster (-88.2%)** |
| Max Client Latency | 2,173.0 ms | **262.7 ms** | **8.3x faster (-87.9%)** |

```mermaid
xychart-beta
    title "50 Simultaneous Cold Requests: p95 Latency (ms)"
    x-axis ["No Stampede Protection (50 DB Queries)", "Single-Flight Protection (1 DB Query)"]
    y-axis "p95 Latency (ms)" 0 --> 2300
    bar [2160.9, 255.6]
```

---

## 6. Trade-Offs & Limitations

- **Write-Heavy Invalidation Churn:** In the 15-VU mixed baseline, 12% of traffic was `PATCH /api/ride/confirm` for the *same* single benchmark user (`414` invalidations in 35s), capping mixed `GET /api/ride` hit ratio at `80.61%` (compared to `99.86%` in read-mostly traffic). In real multi-user production traffic, writes by Customer A never invalidate Customer B's cache.
- **In-Process Single-Flight Scope:** The `inFlight` Promise map eliminates thundering herds within a single Node.js instance (matching our single-instance architecture; Stage 6 horizontal scaling is out of scope). In a multi-replica deployment, a Redis distributed lock (`SET NX PX`) or probabilistic early expiration (XFetch) would extend stampede protection across replicas.
- **Memory Cost:** Pre-serialized unpaginated ride payloads (~750 KB) consume Redis memory quickly under many active heavy users; combining Redis caching with default pagination (`limit=20–50`) keeps Redis memory footprint under a few megabytes.
