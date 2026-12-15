# Stage 2 — Database Engineering (PostgreSQL & Prisma)

> **Scope:** Deep diagnosis of PostgreSQL query plans (`EXPLAIN (ANALYZE, BUFFERS)`), `pg_stat_statements`, `pg_stat_activity`, Prisma ORM query patterns, connection pool sizing, and verified index/query optimizations.

---

## 1. Diagnostic Audit Findings

Enabling `pg_stat_statements` and inspecting Prisma repositories against the 5,000+ ride dataset revealed **six distinct database anti-patterns**:

1. **Zero Secondary Indexes (`pg_indexes`):** Only primary keys and `Customer_email_key` existed. Every foreign-key join and filter (`Session.token`, `Ride.customerId`, `Ride.driverId`, `Ride.createdAt`, `Review.rideId`, `Customer.token`) fell back to full `Seq Scan`.
2. **Double Execution of `authenticateToken`:** `app.ts` mounted `authenticateToken` globally on `/ride`, and `ride-router.ts` mounted it a **second time** on every individual route (`POST /estimate`, `PATCH /confirm`, `GET /`). Under a 35s workload with 1,579 authenticated requests, PostgreSQL executed **`3,158` sequential scans on `Session`** (`109,782` shared buffer hits!).
3. **Severe Over-Fetching in `driverRepository.getDriversWithReviews()`:** Calling `prisma.driver.findMany({ include: { rides: { include: { review: true } } } })` pulled **every `Ride` ever created** for every driver across the entire database on every `POST /ride/estimate` call—even drivers disqualified by `minKm` and rides with zero reviews. In `pg_stat_statements`, **288 calls returned `1,734,682` `Ride` rows (`6,023` rows/call, `10.02ms` mean SQL time)**, making it the #1 consumer of total PostgreSQL execution time (`2,885.35ms`).
4. **Redundant Queries & Non-Atomic Multi-Write in `rideConfirm`:**
   - Executed `driverRepository.findById(driver.id)` **twice sequentially** (`checkDriverExists` followed immediately by `checkDistanceByDriver`).
   - Issued 3 separate non-transactional writes (`createOrigin`, `createDestination`, `createRide`)—risking orphaned `Origin`/`Destination` rows on partial failure.
   - `createRide` used `include: { customer: true, driver: true, origin: true, destination: true }` (fetching 4 joined tables including `Customer.password`) and immediately discarded the entire object to return `{ success: true }`.
5. **In-Memory Sorting (`rides.reverse()`):** `rideRepository.findByCustomerId` and `findByCustomerAndDriverId` lacked SQL `ORDER BY`, forcing full unordered fetches followed by array reversal in Node.js memory.
6. **Unbounded Pool & Over-Sized Connection Count:** Prisma's default connection pool on a 12-core host opened up to 14–26 PostgreSQL backend processes without tuning.

---

## 2. Connection Pool Sizing Experiment

Before applying schema/query changes, we benchmarked `DB_POOL_LIMIT` values of **2, 5, 15, and 30** against `GET /api/ride?driver_id=1` at **25 VUs (12s)** to evaluate contention vs context-switching overhead:

| `connection_limit` | Observed PG Backends (total / active / idle) | Throughput (req/s) | p50 (ms) | p95 (ms) | p99 (ms) | Max (ms) | Errors |
| ---: | :---: | ---: | ---: | ---: | ---: | ---: | ---: |
| **2** | 3 (1 / 2) | 39.13 | 609.99 | 694.06 | 717.86 | 749.59 | 0.00% |
| **5** | 6 (1 / 5) | **53.90** | **447.31** | **519.31** | **578.22** | **624.06** | 0.00% |
| **15** | 16 (1 / 15) | 53.52 | 505.81 | 599.86 | 644.77 | 962.91 | 0.00% |
| **30** | 27 (1 / 26) | 53.73 | 486.49 | 617.69 | 869.63 | 1,040.00 | 0.00% |

```mermaid
xychart-beta
    title "Prisma Connection Pool Size vs p95 & p99 Latency (25 VUs, ms)"
    x-axis ["pool=2", "pool=5", "pool=15", "pool=30"]
    y-axis "Latency (ms)" 0 --> 950
    bar [694.06, 519.31, 599.86, 617.69]
    line [717.86, 578.22, 644.77, 869.63]
```

**Conclusion:**
- `pool=2` starved concurrent queries (-27.4% throughput, `p95=694ms`).
- `pool=5` achieved the **best throughput (`53.90 req/s`) and lowest tail latency (`p95=519ms`, `p99=578ms`)**.
- Increasing to `pool=30` yielded **zero throughput gain** while inflating **`p99` by +50.4% (`578ms -> 870ms`)** and leaving 26 idle PostgreSQL backend processes consuming RAM.
- We configured `DB_POOL_LIMIT=10` (with `pool_timeout=10`) as the balanced default in `docker-compose.yml` to accommodate mixed read/write bursts without backend over-provisioning.

---

## 3. Implemented Optimizations

1. **B-Tree Indexes (Prisma Migration `20261212135019_add_performance_indexes`):**
   - `Session_token_idx` on `"Session"(token)` and `Session_customerId_idx` on `"Session"("customerId")`
   - `Ride_customerId_createdAt_idx` on `"Ride"("customerId", "createdAt")`
   - `Ride_customerId_driverId_createdAt_idx` on `"Ride"("customerId", "driverId", "createdAt")`
   - `Ride_driverId_idx` on `"Ride"("driverId")`
   - `Review_rideId_idx` on `"Review"("rideId")`
   - `Driver_minKm_idx` on `"Driver"("minKm")`
   - `Customer_token_idx` on `"Customer"(token)`
2. **Removed Duplicate `authenticateToken` (`back-end/src/routers/ride-router.ts`):** Cuts `Session` lookups by 50% on every `/ride/*` route; narrowed `Session` projection to `select: { id: true, customerId: true }`.
3. **Refactored `driverRepository.getDriversWithReviews(maxMinKm)`:** Filters eligible drivers in SQL (`minKm <= Math.floor(distanceKm)`) and queries `Review` directly for eligible `driverIds` instead of hydrating 6,000+ `Ride` rows.
4. **Atomic Lean `rideConfirm` (`rideRepository.createRideAtomic`):**
   - Parallelized `checkCustomerExists` (`select: { id: true }`) and single `checkDriverExists` (`select: { id: true, minKm: true }`) via `Promise.all`, eliminating the duplicate `Driver` query.
   - Replaced 3 non-transactional writes + 4 discarded `include` joins with a single atomic Prisma nested write returning only `{ id: true }`.
5. **SQL Ordering & Optional Pagination (`rideRepository` & `ride-controller.ts`):** Replaced JS `rides.reverse()` with SQL `orderBy: [{ createdAt: 'desc' }, { id: 'desc' }]` and added backwards-compatible `limit` (capped at 200) and `offset` query parameters.

---

## 4. Verification: `EXPLAIN (ANALYZE, BUFFERS)` Before vs After

| Query | Plan Before | Plan After | Buffers (Before → After) | Exec Time (Before → After) |
| --- | --- | --- | ---: | ---: |
| **Q1: `Session` by `token`** | `Seq Scan` (1,085 rows filtered) | **`Index Scan using Session_token_idx`** | `32` → **`6` (-81.3%)** | `0.258ms` → **`0.124ms` (-51.9%)** |
| **Q2: `Ride` by `customerId`** | `Seq Scan` (4,571 rows filtered) | **`Bitmap Index Scan` + Heap Scan** | `67` → `85`* (indexed; avoids full scan) | `1.039ms` → **`0.991ms`** (with +250 more rows) |
| **Q3: `Ride` by `customerId + driverId + 30d`** | `Seq Scan` (5,004 rows filtered) | **`Bitmap Index Scan using Ride_customerId_driverId_createdAt_idx`** | `64` → **`42` (-34.4%)** | `1.097ms` → **`0.920ms` (-16.1%)** |
| **Q4: `Review` by `driverId`** | `Seq Scan` on `Ride` (5,895 rows) + `Review` (1,508 rows) | Indexed join via `Ride_driverId_idx` / `Review_rideId_idx` | `84` → reduced per-driver scan | Eliminated 1.73M `Ride` rows in `pg_stat_statements` |

*\*Note: For Q2, `user@test.com` owned ~25% of the entire `Ride` table (~1,574 rows), so PostgreSQL chose a `Bitmap Index Scan` over pure `Index Scan` to minimize random heap I/O; for typical customers with fewer rides, PostgreSQL selects a direct `Index Scan`.*

---

## 5. `pg_stat_statements` & Baseline Impact (Before vs After)

### 5.1 Top SQL Improvements (35s Mixed Baseline Workload)

| Metric | Before (Unoptimized) | After (Stage 2) | Improvement |
| --- | ---: | ---: | ---: |
| `Session` lookup calls | 3,158 | **1,746** | **-44.7% fewer queries** |
| `Session` lookup total SQL time | 776.50 ms | **95.95 ms** | **-87.6%** |
| `Session` lookup mean time | 0.246 ms | **0.055 ms** | **4.5x faster** |
| `Session` shared buffer hits | 109,782 | **5,238** | **-95.2%** |
| `Session` sequential scans | 20,537 (Stage 1) | **0 (`1,931` idx scans)** | **100% eliminated** |
| `Ride` rows read by `getDriversWithReviews` | 1,734,682 rows (288 calls) | **0 unreviewed rides** | **~81% fewer rows** |

### 5.2 End-to-End API Latency & Throughput (15 VUs Mixed Baseline)

| Metric | Before Stage 2 | After Stage 2 | Delta |
| --- | ---: | ---: | ---: |
| **Throughput** | 55.67 req/s | **61.63 req/s** | **+10.7%** |
| **Overall p95** | 491.33 ms | **356.70 ms** | **-27.4%** |
| **Overall p99** | 624.10 ms | **536.43 ms** | **-14.0%** |
| `POST /api/ride/estimate` avg / p95 / p99 | 487.29 / 653.35 / 998.84 ms | **321.27 / 506.17 / 792.26 ms** | **-34.1% / -22.5% / -20.7%** |
| `PATCH /api/ride/confirm` med / avg / p95 | 89.33 / 104.19 / 196.38 ms | **38.94 / 65.12 / 154.17 ms** | **-56.4% / -37.5% / -21.5%** |

### 5.3 Locks & Long Transactions
- Inspecting `pg_stat_activity` showed **zero lock contention** (`wait_event_type = Lock` count = 0) and zero idle-in-transaction sessions after switching `rideConfirm` to a single short nested transaction (`mean_exec_time = 0.290ms`).
- **Automated Regression Suite:** All **7 Jest test suites (41/41 tests)** passed against `ride-connect-test`.

---

## 6. Remaining Bottlenecks Carried Forward

Database tuning eliminated the sequential-scan bottleneck on `Session` and slashed `ride/estimate` and `ride/confirm` latency, exposing the **next two primary bottlenecks**:
1. **Node.js CPU & Serialization (Stage 3):** `POST /api/auth/sign-in` (`bcrypt` cost=12) still consumes ~280–310ms CPU per login, and unpaginated `GET /api/ride` still serializes ~1,500+ rows (~350 KB JSON) on the main Event Loop thread (`172ms` avg).
2. **Repeated Identical Reads (Stage 4):** `Session` lookups (1,746 calls/35s), `Driver + Review` catalogs, route estimates, and customer ride histories repeat identically across requests—making them ideal candidates for Redis cache-aside with TTL and targeted invalidation.
