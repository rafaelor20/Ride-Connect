# Stage 8 — Final Benchmark & Performance Engineering Case Study

> **Scope:** Apples-to-apples Before (Stage 1 unmodified architecture) vs After (fully optimized architecture from Stages 2–5 & 7) comparison on the exact same deterministic dataset (5,021 rides, 604 sessions, 1,508 reviews, 103 customers, 8 drivers), identical k6 workloads, and identical host hardware. *(Stage 6 Horizontal Scalability skipped per plan.)*

---

## 1. Architecture Evolution Summary

| Layer | Original Architecture (Stage 1) | Optimized Architecture (Stage 8) |
| --- | --- | --- |
| **Reverse Proxy (`nginx`)** | HTTP/1.0 upstream (no keep-alive), no gzip, static DNS (permanent 502 on container recreate), default small buffers | `nginx:mainline-alpine` with `upstream` + `zone` + `resolve` (5s Docker DNS), `keepalive 64`, `gzip` level 4 for JSON, `proxy_buffers 16 64k`, strict upstream timeouts |
| **Backend Runtime (`node`)** | Single Express process, duplicate `authenticateToken` on `/ride/*`, weak ETag SHA-1 hashing on every response, `UV_THREADPOOL_SIZE=4`, `bcrypt(12)`, sequential geocoding, unbounded geocode `Map`, no graceful shutdown | Single `authenticateToken`, `etag: false`, `UV_THREADPOOL_SIZE=8`, configurable `BCRYPT_ROUNDS=10`, parallel geocoding with bounded TTL cache, `monitorEventLoopDelay` & runtime/cache/resilience metrics, graceful `SIGTERM`/`SIGINT` drain |
| **Database (`postgres` + Prisma)** | 0 secondary indexes (81.1M seq-scanned tuples), `getDriversWithReviews()` fetching all 5,895+ rides, duplicate `Driver` lookup & 3 non-atomic writes + 4 discarded joins in `rideConfirm`, JS `rides.reverse()`, untuned pool | 8 targeted B-Tree indexes + `Ride.idempotencyKey @unique` + `Driver.version`, lean review query, single atomic interactive transaction with `SELECT ... FOR UPDATE`, SQL `ORDER BY createdAt DESC`, tuned `DB_POOL_LIMIT=10`, `pg_stat_statements` enabled |
| **Caching (`redis:7-alpine`)** | None | Cache-aside with **pre-serialized JSON** for ride history, O(1) version-bump invalidation (`INCR rides:ver:<id>`), session/route/driver caching, single-flight stampede protection (`inFlight` coalescing) |
| **Concurrency & Integrity** | Duplicate bookings on retry, unprotected hot-driver updates, TOCTOU signup race | `Idempotency-Key` enforced atomically via `UNIQUE` constraint, `FOR UPDATE` driver locking, atomic `P2002` signup deduplication (`409 Conflict`), 4 automated concurrency integration tests |
| **Resilience** | 5s external timeouts, no retries, no circuit breaker, false `401`/`400` on DB outage, static `/health` only | `CircuitBreaker` (`CLOSED/OPEN/HALF_OPEN`) + jittered exponential backoff + 2.5s timeout on external APIs, `/health/ready` readiness probe, accurate `503 Service Unavailable`, Redis degraded mode |

---

## 2. Head-to-Head Benchmark Results (Before vs After)

### 2.1 Maximum Endpoint Capacity (50 VUs, 10s, 0.00% Errors)

| Benchmark (50 VUs) | Original (Stage 1) | Optimized (Stage 8) | Improvement |
| --- | ---: | ---: | ---: |
| `GET /api/health` (HTTP Stack Ceiling) | 2,327.50 req/s (`p95=37.48ms`, `p99=47.22ms`) | **4,838.11 req/s** (`p95=14.43ms`, `p99=19.71ms`) | **+107.9% RPS (2.08x), -61.5% p95** |
| `POST /api/ride/estimate` (Cached Route + Drivers) | *83.72 req/s @ 25 VUs (Stage 4 no-cache)* | **647.72 req/s** (`p50=73.67ms`, `p95=89.57ms`, `p99=101.05ms`) | **+673.7% RPS (7.7x)** |
| `GET /api/ride` (100 VUs, ~590 KB JSON/req) | 65.56 req/s (`p95=1,720ms`, `p99=1,880ms`) | **238.81 req/s** (`p95=448.76ms`, `p99=457.60ms`) | **+264.3% RPS (3.64x), -73.9% p95** |

### 2.2 Baseline Mixed Workload (15 VUs, 35s — Identical Run 1 & Run 2)

| Metric / Endpoint | Stage 1 (Original, Run 1) | Stage 8 (Optimized, Run 1) | Delta |
| --- | ---: | ---: | ---: |
| **Throughput (Run 1 / Run 2)** | 65.68 / 58.50 req/s | **133.57 / 115.57 req/s** | **+103.4% / +97.6% (2.0x)** |
| **Total Requests (Run 1)** | 2,339 | **4,720** | **+101.8%** |
| **Error Rate** | 0.00% | **0.00%** | 0.00% |
| **Overall `p50`** | 66.18 ms | **18.17 ms** | **-72.5%** |
| **Overall `p95`** | 448.90 ms | **240.76 ms** | **-46.4%** |
| **Overall `p99`** | 600.37 ms | **258.98 ms** | **-56.9%** |
| `POST /api/ride/estimate` (`p50 / p95 / p99`) | 422.50 / 620.04 / 1,250.00 ms | **6.92 / 28.66 / 48.03 ms** | **-98.4% / -95.4% / -96.2%** |
| `PATCH /api/ride/confirm` (`p50 / p95 / p99`) | 85.96 / 178.99 / 255.82 ms | **25.10 / 59.24 / 85.95 ms** | **-70.8% / -66.9% / -66.4%** |
| `GET /api/ride` (`p50 / p95 / p99`) | 60.15 / 122.56 / 160.01 ms | **35.59 / 78.36 / 100.82 ms** | **-40.8% / -36.1% / -37.0%** |
| `GET /api/ride?driver_id` (`p50 / p95 / p99`) | 27.81 / 95.65 / 136.60 ms | **13.39 / 46.45 / 70.10 ms** | **-51.9% / -51.4% / -48.7%** |
| `POST /api/auth/sign-in` (`p50 / p95 / p99`) | 276.09 / 362.55 / 549.55 ms | **240.51 / 267.54 / 307.95 ms** | **-12.9% / -26.2% / -44.0%** |
| `GET /api/health` (`p95 / p99`) | 70.21 / 104.13 ms | **11.49 / 18.20 ms** | **-83.6% / -82.5%** |

```mermaid
xychart-beta
    title "Baseline Mixed Workload: Per-Endpoint p95 Latency Before vs After (ms)"
    x-axis ["health", "ride?driver", "ride_list", "confirm", "sign-in", "estimate"]
    y-axis "p95 Latency (ms)" 0 --> 650
    bar [70.21, 95.65, 122.56, 178.99, 362.55, 620.04]
    line [11.49, 46.45, 78.36, 59.24, 267.54, 28.66]
```

### 2.3 Concurrency Scaling Curve (`GET /api/ride`, 1 to 100 VUs)

| VUs | Stage 1 RPS | Stage 8 RPS | RPS Gain | Stage 1 `p95` (ms) | Stage 8 `p95` (ms) | `p95` Reduction |
| ---: | ---: | ---: | ---: | ---: | ---: | ---: |
| 1 | 18.29 | **147.68** | **8.07x** | 76.06 | **8.64** | **-88.6%** |
| 5 | 49.72 | **217.92** | **4.38x** | 118.92 | **26.98** | **-77.3%** |
| 10 | 59.54 | **217.36** | **3.65x** | 178.18 | **53.70** | **-69.9%** |
| 25 | 63.84 | **210.83** | **3.30x** | 475.32 | **132.63** | **-72.1%** |
| 50 | 61.88 | **231.71** | **3.74x** | 1,050.00 | **243.13** | **-76.8%** |
| 100 | 65.56 | **238.81** | **3.64x** | 1,720.00 | **448.76** | **-73.9%** |

```mermaid
xychart-beta
    title "GET /api/ride Throughput (req/s): Stage 1 Original vs Stage 8 Optimized"
    x-axis ["1 VU", "5 VUs", "10 VUs", "25 VUs", "50 VUs", "100 VUs"]
    y-axis "Requests / sec" 0 --> 260
    bar [18.29, 49.72, 59.54, 63.84, 61.88, 65.56]
    line [147.68, 217.92, 217.36, 210.83, 231.71, 238.81]
```

### 2.4 High-Concurrency Stress Test (Ramp 10 → 150 VUs Mixed Workload, 63s)

| Stress Metric (150 VUs Mixed) | Stage 1 (Original) | Stage 8 (Optimized) | Improvement |
| --- | ---: | ---: | ---: |
| **Total Requests Completed** | 3,427 | **7,774** | **+126.8% (2.27x)** |
| **Sustained Throughput** | 53.66 req/s | **122.92 req/s** | **+129.1% (2.29x)** |
| **Error Rate** | 0.00% | **0.00%** | 0.00% |
| **Data Delivered** | 920 MB (14 MB/s) | **3.8 GB (60 MB/s)** | **4.13x bandwidth** |
| **Overall `p50` / `p95` / `p99`** | 802.44 / 2,730 / 3,210 ms | **426.88 / 1,040 / 1,200 ms** | **-46.8% / -61.9% / -62.6%** |
| `POST /api/ride/estimate` `p95` / `p99` | 3,040 / 3,630 ms | **725.05 / 886.19 ms** | **-76.1% / -75.6%** |
| `PATCH /api/ride/confirm` `p95` / `p99` | 2,680 / 3,080 ms | **945.07 / 1,120.00 ms** | **-64.7% / -63.6%** |
| `GET /api/ride` `p95` / `p99` | 2,540 / 3,120 ms | **1,060 / 1,240 ms** | **-58.3% / -60.3%** |
| `GET /api/ride?driver_id=1` `p95` / `p99` | 2,600 / 3,170 ms | **1,050 / 1,240 ms** | **-59.6% / -60.9%** |
| `POST /api/auth/sign-in` `p95` / `p99` | 1,810 / 2,380 ms | **1,060 / 1,210 ms** | **-41.4% / -49.2%** |

---

## 3. Resource Cost & Efficiency Comparison (During 150-VU Stress)

| Resource Metric | Stage 1 (Original, 53.7 req/s) | Stage 8 (Optimized, 122.9 req/s) | Efficiency Gain |
| --- | ---: | ---: | --- |
| `ride_connect_node` Peak CPU | 535.16% (stress) / 557.70% (baseline) | **485.42%** (while serving **2.29x** RPS!) | **-60.4% Node CPU per request** |
| `ride_connect_node` Peak RAM | 475.2 MiB | **423.5 MiB** | **-10.9% RAM** |
| `ride_connect_db` Peak CPU | 59.65% | **34.74%** | **-41.8% DB CPU (-74.6% per req!)** |
| `ride_connect_db` Peak RAM | 297.9 MiB | **252.8 MiB** | **-15.1% DB RAM** |
| `ride_connect_db` Connections | 14 | **11** | **-21.4% PG backends** |
| `ride_connect_nginx` Peak CPU / RAM | 4.80% / 21.18 MiB | 20.17% / 18.09 MiB | Compressing & proxying **4.13x** payload (`60 MB/s`) |
| `ride_connect_redis` Peak CPU / RAM | *N/A* | **3.21% / 279.4 MiB** | Absorbed **13,608 hits + 3,508 stampede coalesces** |
| **PG `tup_returned` (Stress)** | **81,115,154** | **5,584,740** | **-93.1% tuples read** |
| **PG `Session` `seq_scan`** | **20,537** | **0 (`374` idx scans)** | **-100% eliminated** |
| **PG `Ride` `seq_scan`** | **9,389** | **1 (`1,898` idx scans)** | **-99.99% eliminated** |
| **PG Disk Reads (`blks_read`)** | 8 | **0** | 100% shared-buffer hit ratio |

---

## 4. Notable Edge Case Caught & Resolved During Stage 8

During the initial Stage 8 max-RPS sweep (`GET /api/health` followed immediately by `POST /api/ride/estimate`, >26,000 requests in 20s), Nginx logged `connect() to 172.20.0.4:5000 failed (99: Address not available)` (ephemeral TCP port exhaustion) because Stage 7's `set $backend_upstream` variable bypassed Nginx's upstream keep-alive pool. Upgrading `nginx/nginx.conf` to Nginx 1.27.3+/1.31.11's native `upstream node_backend { zone node_backend 64k; server node:5000 resolve; keepalive 64; }` plus `proxy_buffers 16 64k` eliminated both the ephemeral port exhaustion (**`0.00%` errors at `4,838 req/s`**) and upstream disk temp-file spills while retaining 5-second dynamic DNS auto-recovery on container restarts.

---

## 5. Key Takeaways & Next Architectural Frontier

1. **Cumulative Impact:** Across Stages 1–5 and 7–8, without adding a single extra backend replica (Stage 6 skipped), Ride-Connect achieved **2.0x–2.3x higher mixed throughput**, **3.6x–8.1x higher read/estimate throughput**, **-46% to -96% lower `p95`/`p99` latency**, **-93.1% fewer PostgreSQL tuple reads**, **zero duplicate bookings under concurrency**, and **automatic fault tolerance** across external APIs, Redis, PostgreSQL, and container restarts.
2. **Current Single-Instance Ceiling & Future Recommendations:**
   - **Default Pagination on `GET /api/ride`:** The largest remaining cost under high concurrency is returning all 500–2,000 rides (~590 KB) when clients omit `?limit=`. Enforcing a sensible default page size (e.g., `limit=25` with cursor pagination) in the frontend & API would cut network bandwidth by >95% and push `GET /api/ride` past **2,000+ req/s** on a single Node.js process.
   - **Existing Seeded User Password Hash:** Seeded `user@test.com` still uses a legacy `$2b$12$` hash (~230ms CPU/login). Re-hashing on successful login to `BCRYPT_ROUNDS=10` (already default for new accounts) cuts sign-in latency from `240ms` to `~60ms` (4x faster logins).
   - **Horizontal Scaling (Future Stage 6 / Kubernetes):** With Redis externalized for session/route/history caching, PostgreSQL pool bounded to `10` connections per pod, `/health/ready` readiness probes, and graceful `SIGTERM` shutdown already in place, the backend is ready for multi-replica Kubernetes deployment once PgBouncer and distributed single-flight locking are added.
