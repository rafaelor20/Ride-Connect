# Stage 1 — Establishing the Baseline (Observability & Methodology)

> **Scope:** Unmodified original Ride-Connect architecture (`nginx` + `node` Express/Prisma + `postgres:17-alpine`) benchmarked under realistic seeded data volume before any optimization.

---

## 1. Objective & Investigation Questions

This baseline establishes how the original Ride-Connect system behaves under smoke, steady-state, stepped concurrency, and stress workloads so every subsequent engineering change can be measured objectively against an unmodified reference.

Key questions investigated:
1. What is the maximum request capacity (RPS) of the system?
2. At what virtual user (VU) concurrency does latency begin to climb?
3. Which endpoint exhibits the highest `p95` and `p99` latency?
4. Is the bottleneck in Node.js, PostgreSQL, Nginx, or host infrastructure?
5. Is the load-generator machine running k6 bottlenecking the test?

---

## 2. Test Environment & Methodology

### 2.1 Host & Container Topology
- **Host CPU:** 12 logical cores (`linux/amd64`)
- **Host Memory:** 46.96 GiB RAM (40 GiB available)
- **Container Stack (unmodified `docker-compose.yml`, isolated ports):**
  - `ride_connect_nginx`: `nginx:mainline-alpine` (reverse proxy `/api/* -> node:5000`, exposed on host port `18080`)
  - `ride_connect_node`: `node:20-slim`, Express 4.18 + Prisma 4.16 (single process, default Prisma pool & libuv threadpool)
  - `ride_connect_db`: `postgres:17-alpine` (default config, exposed on host port `15433`)
- **Load Generator:** `grafana/k6:latest` (`k6 v2.4.0`) running in Docker (`--network host`) via scripts in `benchmarks/k6/`.
- **Telemetry Collector:** `benchmarks/scripts/collect-metrics.sh` polling every 2 seconds for `docker stats`, `/proc/loadavg`, `pg_stat_activity`, `pg_stat_user_tables`, and `pg_stat_database`.

### 2.2 Seeded Dataset Volume
Before Stage 1 runs, the default seeded database was expanded deterministically (`benchmarks/scripts/seed-benchmark-data.sql`) so sequential scans, unindexed foreign keys, and over-fetching manifest realistically:

| Table | Initial Live Tuples | Notes |
| --- | ---: | --- |
| `Ride` | 5,021 | Includes 405 rides for benchmark user `user@test.com` |
| `Review` | 1,508 | ~30% of rides across 8 drivers |
| `Session` | 604 | Simulates active/historical bearer sessions |
| `Customer` | 103 | 3 default + 100 synthetic accounts |
| `Driver` | 8 | Default seeded drivers |
| `Origin` / `Destination` | 5 / 5 | Seeded addresses (grows with each `ride/confirm`) |

### 2.3 Workload Suite
1. **Smoke (`benchmarks/k6/smoke.js`):** 2 VUs for 15s exercising all 5 core API endpoints.
2. **Baseline Run 1 & Run 2 (`benchmarks/k6/baseline.js`):** 15 VUs (5s ramp-up, 25s steady, 5s ramp-down) repeated twice to verify consistency. Traffic mix: `10% GET /api/health`, `10% POST /api/auth/sign-in`, `30% GET /api/ride`, `22% GET /api/ride?driver_id=1..5`, `16% POST /api/ride/estimate`, `12% PATCH /api/ride/confirm`.
3. **VU Concurrency Sweep (`benchmarks/k6/step-vu.js`):** 1, 5, 10, 25, 50, and 100 VUs (10s each) targeting `GET /api/ride` to pinpoint the latency inflection point and throughput plateau.
4. **HTTP Stack Ceiling (`step-vu.js`, `TARGET=health`):** 50 VUs for 10s on `GET /api/health` to isolate Nginx + Express capacity from database and crypto work.
5. **Stress Test (`benchmarks/k6/stress.js`):** Ramping `10 -> 25 -> 50 -> 100 -> 150 VUs` over 63s on a realistic mixed workload (`45% ride_list`, `25% ride_driver`, `15% ride_estimate`, `10% ride_confirm`, `5% sign_in`).

---

## 3. Experimental Results

### 3.1 Smoke Test Summary
- **Requests:** 111 (`6.81 req/s`), **Error Rate:** `0.00%` (111/111 checks passed)
- **Latency:** `min=1.29ms`, `med=43.47ms`, `avg=190.68ms`, `p95=427.59ms`, `p99=4.46s`, `max=4.96s`
- **Observation:** First cold `POST /api/ride/estimate` triggered external Nominatim + OSRM lookups (~4.4–4.9s tail spike) before Nominatim coordinates were cached in Node memory.

### 3.2 Baseline Consistency (Run 1 vs Run 2 — 15 VUs Mixed Workload)

| Metric / Endpoint | Baseline Run 1 | Baseline Run 2 | Delta (Run 2 vs Run 1) |
| --- | ---: | ---: | ---: |
| **Throughput (req/s)** | **65.68 req/s** | **58.50 req/s** | -10.9% |
| **Total Requests** | 2,339 | 2,062 | -11.8% |
| **Error Rate** | 0.00% | 0.00% | 0.0% |
| **Data Received** | 203 MB (5.7 MB/s) | 256 MB (7.2 MB/s) | +26.1% |
| **Overall p50 / p95 / p99** | 66.18ms / 448.90ms / 600.37ms | 103.84ms / 503.49ms / 812.32ms | +56.9% / +12.2% / +35.3% |
| `GET /api/health` (p50 / p95 / p99) | 6.91ms / 70.21ms / 104.13ms | 7.88ms / 77.59ms / 146.24ms | +10.5% p95 |
| `GET /api/ride` (p50 / p95 / p99) | 60.15ms / 122.56ms / 160.01ms | 102.54ms / 203.52ms / 243.46ms | **+66.1% p95** |
| `GET /api/ride?driver_id` (p50 / p95 / p99) | 27.81ms / 95.65ms / 136.60ms | 40.53ms / 126.59ms / 167.66ms | +32.3% p95 |
| `PATCH /api/ride/confirm` (p50 / p95 / p99) | 85.96ms / 178.99ms / 255.82ms | 108.97ms / 220.16ms / 497.10ms | +23.0% p95 |
| `POST /api/auth/sign-in` (p50 / p95 / p99) | 276.09ms / 362.55ms / 549.55ms | 296.00ms / 444.57ms / 1,010ms | +22.6% p95 |
| `POST /api/ride/estimate` (p50 / p95 / p99) | 422.50ms / **620.04ms** / **1,250ms** | 449.71ms / **765.85ms** / **1,020ms** | +23.5% p95 |

> **Key Consistency Finding:** Run 2 degraded by ~11% throughput and +66% `GET /api/ride` p95 latency compared to Run 1. This is **not random noise**—it is a direct architectural flaw: every `PATCH /api/ride/confirm` appends another unpaginated ride row for `user@test.com` and every `POST /api/auth/sign-in` appends an unindexed `Session` row. As rows accumulate, unbounded `GET /api/ride` payloads grew from ~203 MB to ~256 MB per 35s window, progressively degrading serialization and scan performance.

```mermaid
xychart-beta
    title "Baseline Per-Endpoint p95 vs p99 Latency (Run 1, ms)"
    x-axis ["health", "ride?driver", "ride_list", "confirm", "sign-in", "estimate"]
    y-axis "Latency (ms)" 0 --> 1300
    bar [70.21, 95.65, 122.56, 178.99, 362.55, 620.04]
    line [104.13, 136.60, 160.01, 255.82, 549.55, 1250.00]
```

### 3.3 Concurrency Scaling Sweep (`GET /api/ride`, 1 to 100 VUs)

| VUs | Throughput (req/s) | p50 (ms) | p95 (ms) | p99 (ms) | Max (ms) | Payload Rate |
| ---: | ---: | ---: | ---: | ---: | ---: | ---: |
| 1 | 18.29 | 52.80 | 76.06 | 80.00 | 249.37 | 6.3 MB/s |
| 5 | 49.72 | 97.84 | 118.92 | 129.44 | 228.30 | 17 MB/s |
| 10 | 59.54 | 163.61 | 178.18 | 243.25 | 274.67 | 20 MB/s |
| 25 | 63.84 | 421.80 | 475.32 | 505.31 | 547.45 | 22 MB/s |
| 50 | 61.88 | 762.32 | 1,050.00 | 1,190.00 | 1,270.00 | 21 MB/s |
| 100 | 65.56 | 1,470.00 | 1,720.00 | 1,880.00 | 1,890.00 | 23 MB/s |

- **HTTP Stack Ceiling (`GET /api/health` @ 50 VUs):** **2,327.50 req/s**, `p50=18.32ms`, `p95=37.48ms`, `p99=47.22ms`, `0.00%` errors.

```mermaid
xychart-beta
    title "GET /api/ride Throughput (req/s) vs Virtual Users"
    x-axis ["1 VU", "5 VUs", "10 VUs", "25 VUs", "50 VUs", "100 VUs"]
    y-axis "Requests / sec" 0 --> 80
    line [18.29, 49.72, 59.54, 63.84, 61.88, 65.56]
```

```mermaid
xychart-beta
    title "GET /api/ride p95 Latency (ms) vs Virtual Users"
    x-axis ["1 VU", "5 VUs", "10 VUs", "25 VUs", "50 VUs", "100 VUs"]
    y-axis "p95 Latency (ms)" 0 --> 1800
    line [76.06, 118.92, 178.18, 475.32, 1050.00, 1720.00]
```

### 3.4 Stress Test Summary (Ramp 10 → 150 VUs Mixed Workload)
- **Total Requests:** 3,427 in 63.9s (**53.66 req/s**), **Error Rate:** `0.00%`, **Data Received:** `920 MB` (`14 MB/s`)
- **Overall Latency:** `avg=1.06s`, `p50=802.44ms`, `p95=2.73s`, `p99=3.21s`, `max=3.80s`
- **Per-Endpoint Tail Latency under 150-VU Stress:**

| Endpoint | p50 | p95 | p99 | Max |
| --- | ---: | ---: | ---: | ---: |
| `POST /api/ride/estimate` | 1.08s | **3.04s** | **3.63s** | 3.80s |
| `PATCH /api/ride/confirm` | 491.58ms | 2.68s | 3.08s | 3.53s |
| `GET /api/ride?driver_id=1` | 735.53ms | 2.60s | 3.17s | 3.27s |
| `GET /api/ride` | 790.04ms | 2.54s | 3.12s | 3.25s |
| `POST /api/auth/sign-in` | 666.58ms | 1.81s | 2.38s | 2.54s |

---

## 4. Resource Utilization & PostgreSQL Telemetry

### 4.1 Container CPU & Memory (Observed Peak During Baseline & Stress)

| Container | Peak CPU % | Peak Memory | PIDs | Role / Saturation Assessment |
| --- | ---: | ---: | ---: | --- |
| `ride_connect_node` | **557.70%** (baseline) / **535.16%** (stress) | **475.2 MiB** | 45 | **Primary bottleneck** — JS event loop + Prisma query engine + 4 libuv `bcrypt` threads saturated |
| `ride_connect_db` | **59.65%** | **297.9 MiB** | 19 | Secondary bottleneck — heavy sequential scans consuming CPU & shared buffers |
| `ride_connect_nginx` | **4.80%** | **21.18 MiB** | 13 | Idle / negligible overhead |
| `k6_runner` | **10.57%** | **130.4 MiB** | 18 | Idle — **not** limiting the benchmark |

### 4.2 PostgreSQL Active Connections & Table Scan Telemetry
- **Active Connections (`pg_stat_activity`):** Maximum **14 connections** (`1–2 active`, `12–13 idle`) — matches Prisma's default connection pool on a 12-core machine (`num_cpus * 2 + 1` capped/managed lazily).
- **Cumulative Table Scan Breakdown (`pg_stat_user_tables` after Stage 1):**

| Table | Live Tuples | `seq_scan` | `seq_tup_read` | `idx_scan` | `idx_tup_fetch` | Diagnosis |
| --- | ---: | ---: | ---: | ---: | ---: | --- |
| `Ride` | 5,895 | **9,389** | **51,852,890** | 870 | 870 | Missing indexes on `customerId`, `driverId`, `createdAt`; full scans on every list & estimate |
| `Session` | 1,189 | **20,537** | **18,466,586** | 583 | 583 | Missing index on `Session.token` **AND** `authenticateToken` executes **twice** per `/ride/*` request |
| `Origin` | 879 | 8,204 | 4,139,854 | 2,586 | 236,395 | Repeated full scans when joining rides |
| `Destination` | 879 | 8,164 | 4,123,111 | 2,626 | 253,252 | Repeated full scans when joining rides |
| `Review` | 1,508* | **1,208** | **1,821,664** | **0** | **0** | Missing index on `Review.rideId`; full scan inside `getDriversWithReviews()` |
| `Driver` | 8 | 14,724 | 88,543 | 0 | 0 | Queried repeatedly (twice per `rideConfirm`) with no cache |
| `Customer` | 103 | 13,175 | 101,915 | 0 | 0 | Redundant `checkCustomerExists` on every authenticated request |

*`pg_stat_database`: `81,782` commits, `0` rollbacks, `1,551,842` buffer hits vs `8` disk reads (`99.9995%` buffer cache hit ratio), **`81,115,154` tuples returned**.*

---

## 5. Direct Answers to Stage 1 Investigations

1. **Maximum capacity (RPS):**
   - Pure HTTP/Nginx/Express ceiling (`GET /api/health`): **2,327.5 req/s** at 50 VUs.
   - Real authenticated DB workload (`GET /api/ride`): plateaus at **~63–66 req/s**.
   - Realistic mixed workload (`stress_mixed`): plateaus at **53.7 req/s** (and **58.5–65.7 req/s** at 15 VUs).
2. **At what VU count does latency begin to climb?**
   - Latency already doubles between **1 VU (`p95=76.06ms`)** and **10 VUs (`p95=178.18ms`)** as throughput approaches the ~60 req/s ceiling.
   - Beyond **10 VUs**, throughput flattens completely (~60–65 req/s) and latency grows linearly with queue depth (`25 VUs -> 475ms`, `50 VUs -> 1.05s`, `100 VUs -> 1.72s`). The **knee of the curve is at ~10 VUs**.
3. **Which endpoint has the highest p95 and p99?**
   - **`POST /api/ride/estimate`** (`p95=620–766ms`, `p99=1.02–1.25s` at 15 VUs; `p95=3.04s`, `p99=3.63s` at 150 VUs), driven by external routing HTTP calls + `driverRepository.getDriversWithReviews()` fetching every ride and review in the entire database on every estimate.
   - Second worst: **`POST /api/auth/sign-in`** (`p95=363–445ms`, `p99=550–1,010ms`), driven by `bcrypt` cost factor 12 (~250ms CPU floor per login).
4. **Where is the primary bottleneck?**
   - **Primary:** `ride_connect_node` (`535–558%` CPU, `475 MiB` RAM) caused by:
     - Double execution of `authenticateToken` (`app.ts` mounts it on `/ride`, and `ride-router.ts` mounts it again on every route).
     - Massive JSON payloads (`~340 KB` per `GET /api/ride` response, `920 MB` in 63s) due to unpaginated queries and over-fetching all rides/reviews in `getDriversWithReviews()`.
     - CPU-bound `bcrypt(12)` saturating the 4-thread libuv pool during sign-ins.
   - **Secondary:** `ride_connect_db` (`~60%` CPU, **81.1M tuples sequentially scanned**) due to zero secondary indexes on `Session.token`, `Ride.*`, and `Review.rideId`.
   - **Not a bottleneck:** Nginx (`<5%` CPU) and host RAM/network.
5. **Is the k6 load-generator machine limiting the test?**
   - **No.** `k6_runner` consumed `<11%` of a single core (`10.57%` out of `1200%` host capacity) and `130 MiB` RAM. Host 1-minute load average peaked at `7.70` across 12 cores (`~64%` total host capacity).

---

## 6. Limitations & Methodological Notes

- **State Accumulation Across Runs:** Because `PATCH /api/ride/confirm` inserts new rides for `user@test.com` and `POST /api/auth/sign-in` inserts new `Session` rows without cleanup, table sizes grow during continuous testing (visible between Baseline Run 1 and Run 2). Later stages will benchmark against fresh deterministic dataset resets so before/after comparisons remain strictly apples-to-apples.
- **External Network Dependency on `POST /api/ride/estimate`:** In Free/Demo mode, Nominatim and OSRM are queried over the public internet (`router.project-osrm.org`), introducing external network latency variance (~330ms–1.2s).
- **Single-Host Docker Networking:** Running k6, Nginx, Node.js, and PostgreSQL on the same physical host eliminates WAN latency and shares CPU cache/memory bandwidth; production network RTT would add a constant offset.
