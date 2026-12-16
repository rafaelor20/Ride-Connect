# Stage 3 — Node.js & Concurrency (Runtime, Event Loop & Profiling)

> **Scope:** Deep analysis of the Node.js v20 runtime under load—Event Loop Delay (`monitorEventLoopDelay`), V8 CPU profiling (`--cpu-prof`), heap & Garbage Collection behavior, synchronous vs asynchronous vs Worker Threads evaluation, and targeted runtime optimizations.

---

## 1. Runtime & Concurrency Audit Findings

Inspecting the Node.js backend code and profiling it under live load revealed **five runtime-level bottlenecks**:

1. **Synchronous Large-Payload JSON Serialization & ETag Hashing on the Main Event Loop:**
   - Express defaults to `etag: 'weak'`, which synchronously computes a SHA-1 hash over every response body on the single-threaded JS Event Loop. On `GET /api/ride` (~340–650 KB JSON), ETag hashing alone added **+86.8% CPU overhead** on top of `JSON.stringify`.
2. **Prisma Hydration & GC Churn on Unpaginated Lists:**
   - Hydrating 1,500–2,200 `Ride` records per request allocates thousands of temporary JS objects and `Date` instances, driving Event Loop Delay to **`p95=174.46ms` / `p99=261.49ms` / `max=383.78ms`** and V8 GC time to `4.7%` of all active CPU.
3. **CPU-Bound `bcrypt` Threadpool Contention (`UV_THREADPOOL_SIZE=4`, Cost=12):**
   - `bcrypt.compare` / `bcrypt.hash` run natively in C++ on libuv's worker threadpool (default size **4**). At cost factor 12 (~220ms/op), a single Node.js process is hard-capped at ~16–18 concurrent logins/sec, and `bcrypt` work competes with DNS lookups and file I/O sharing the same 4 threads.
4. **Sequential External Geocoding & Unbounded In-Memory Cache (`maps-provider.ts`):**
   - `estimateWithFreeProvider` awaited `geocodeWithNominatim(origin)` and `geocodeWithNominatim(destination)` sequentially instead of concurrently (`Promise.all`).
   - `geocodeCache` was an unbounded `Map` with no TTL or max-entry eviction—an eventual memory leak under high-cardinality addresses.
5. **Missing Nginx HTTP/1.1 Keep-Alive & Gzip Compression:**
   - `nginx.conf` opened a new TCP connection to `node:5000` per request (HTTP/1.0 default in `proxy_pass`) and served raw uncompressed JSON (`546 MB` over 35s).

---

## 2. Experiment 3A: Synchronous vs Asynchronous vs Worker Threads Lab

We executed a controlled Node.js v20 benchmark (`benchmarks/scripts/stage3-concurrency-lab.js`) inside the `ride-connect-node` container comparing synchronous execution, libuv async threadpool (`UV_THREADPOOL_SIZE=4` vs `8`), `bcrypt` cost factors (`12` vs `10`), and `worker_threads`.

### 2.1 Password Hashing Concurrency (16 Operations)

| Execution Strategy | `UV_THREADPOOL_SIZE` | Total Elapsed (ms) | Speedup vs Sync | Event Loop Delay `p95` (ms) | Verdict |
| --- | :---: | ---: | ---: | ---: | --- |
| `bcrypt.compareSync` (cost 12) | 4 | **3,436.56** | 1.0x | *Blocked 3,436ms* | Catastrophic — freezes Event Loop |
| `bcrypt.compare` async (cost 12) | 4 | 862.58 | **4.0x** | 10.11 | Good — non-blocking, pool-capped |
| `bcrypt.compare` async (cost 12) | **8** | **528.05** | **6.5x** | 10.28 | Better — 1.63x faster than default pool |
| `worker_threads` (16 workers, cost 12) | 8 | 759.37 | 4.5x | 13.23 | **Worse than libuv pool=8** (isolate spawn overhead) |
| `bcrypt.compare` async (cost **10**) | 4 | 215.27 | **16.0x** | 10.09 | 4.0x faster than cost 12 (OWASP compliant) |
| `bcrypt.compare` async (cost **10**) | **8** | **133.23** | **25.8x** | 10.64 | **Optimal** — non-blocking & 25.8x faster |

```mermaid
xychart-beta
    title "16 Concurrent bcrypt Operations: Total Elapsed Time (ms, lower is better)"
    x-axis ["Sync c12", "Async c12 p4", "Workers c12", "Async c12 p8", "Async c10 p4", "Async c10 p8"]
    y-axis "Elapsed Time (ms)" 0 --> 3600
    bar [3436.56, 862.58, 759.37, 528.05, 215.27, 133.23]
```

### 2.2 Large JSON Serialization & Express ETag Cost (1,500 Rides ≈ 340 KB)

| Serialization Strategy | Iterations | Total Elapsed (ms) | Per-Op (ms) | Heap Delta (MiB) |
| --- | ---: | ---: | ---: | ---: |
| Main thread `JSON.stringify` + Express ETag SHA-1 | 50 | 187.66 | 3.75 ms | +14.75 |
| Main thread `JSON.stringify` (ETag disabled) | 50 | **96.85** | **1.94 ms (-48.3%)** | -5.96 |
| Main thread paginated (50 rides ≈ 11 KB, no ETag) | 50 | **3.31** | **0.066 ms (56.8x faster)** | +1.60 |
| `worker_threads` (`postMessage` + stringify + hash) | 8 | 138.47 | **17.31 ms (8.9x slower)** | -11.83 |

### 2.3 Worker Threads Evaluation Verdict
Our experiments empirically prove that **Worker Threads are NOT justified for Ride-Connect's current workload**:
- For **`bcrypt`**, the native C++ addon already offloads CPU work to libuv's C++ threadpool. Tuning `UV_THREADPOOL_SIZE=8` (`528ms`) beat `worker_threads` (`759ms`) by **30.5%** without V8 isolate memory overhead (~10–20 MiB per worker).
- For **large JSON serialization**, transferring 1,500 JS objects to a Worker Thread requires V8 structured cloning on the main thread (`17.31ms/op` vs `1.94ms/op` direct `JSON.stringify` — **8.9x slower**). The true fix is **disabling ETag hashing**, **pagination**, and **caching pre-serialized JSON strings in Redis (Stage 4)**.

---

## 3. Experiment 3B: Live Event Loop Delay & Memory Under Load

We added lightweight native instrumentation (`back-end/src/utils/runtime-metrics.ts` using `perf_hooks.monitorEventLoopDelay({ resolution: 10 })` + `v8.getHeapStatistics()`, exposed at `GET /api/metrics/runtime`) and measured live runtime metrics under 25-VU workloads:

| Live Workload (25 VUs, 12s) | Throughput | EL Delay `p50` | EL Delay `p95` | EL Delay `p99` | EL Delay `max` | RSS / Heap Used |
| --- | ---: | ---: | ---: | ---: | ---: | ---: |
| `POST /api/auth/sign-in` (async `bcrypt`, pool=8) | **33.96 req/s** | 10.08 ms | **10.95 ms** | **12.08 ms** | **21.97 ms** | 190.2 / 19.5 MiB |
| `GET /api/ride` (unpaginated ~650 KB JSON) | 34.28 req/s | 10.09 ms | **174.46 ms** | **261.49 ms** | **383.78 ms** | 254.6 / 32.3 MiB |
| Mixed Baseline (15 VUs, 35s) | **63.60 req/s** | 10.16 ms | 50.99 ms | 124.65 ms | 187.17 ms | 310.7 / 47.0 MiB |

> **Key Insight:** Asynchronous `bcrypt` on `UV_THREADPOOL_SIZE=8` keeps Event Loop Delay flat at **`10.95ms` p95** (effectively zero blocking above the 10ms sampling resolution) while doubling sign-in throughput to **33.96 req/s**. Conversely, unpaginated `GET /api/ride` **blocks the Event Loop up to `383.78ms`** (`p95=174.46ms`), explaining why even `GET /api/health` saw `p95=110ms` during mixed load!

---

## 4. Experiment 3C: V8 CPU Profiling (`node --cpu-prof`)

We captured a 10-second V8 CPU profile (`node --cpu-prof`) on the live backend under 20 VUs (75% `GET /ride`, 25% `POST /ride/estimate`), collecting **12,424 samples** (`8,812.2 ms` active CPU = `63.9%` of wall time):

| Rank | Self CPU Time (ms) | % of Active CPU | Function / Location | Root Cause |
| ---: | ---: | ---: | --- | --- |
| 1 | **3,064.68** | **34.8%** | `stringify [response.js:1154]` | Express `JSON.stringify` of huge unpaginated ride arrays |
| 2 | **1,276.09** | **14.5%** | `parseEngineResponse [library.js:107]` | Prisma deserializing large query payloads from Rust engine |
| 3 | 861.38 | 9.8% | `(program)` | Native C++ / kernel I/O & buffer syscalls |
| 4 | **445.78** | **5.1%** | `DateTime [library.js:161]` | Prisma instantiating thousands of JS `Date` objects |
| 5 | **415.50** | **4.7%** | `(garbage collector)` | V8 Scavenge & Mark-Sweep cleaning ephemeral response objects |
| 6 | **332.45** | **3.8%** | `Gi [library.js:161]` | Prisma client row hydration |
| 7 | 330.52 | 3.8% | `createPublicKey [keys:609]` | Outbound HTTPS TLS handshakes to OSRM/Nominatim |
| 8 | 152.03 | 1.7% | `write [node:buffer:633]` | Writing large response buffers to socket |

```mermaid
xychart-beta
    title "V8 CPU Profile Breakdown (% of Active Main-Thread CPU)"
    x-axis ["JSON.stringify", "Prisma parse", "C++/kernel", "Prisma Date", "V8 GC", "Prisma hydrate", "TLS/Crypto"]
    y-axis "% Active CPU" 0 --> 40
    bar [34.8, 14.5, 9.8, 5.1, 4.7, 3.8, 3.8]
```

**Total Serialization + Hydration + GC Overhead:** **`62.9%` of all active Node.js main-thread CPU time** (`34.8% + 14.5% + 5.1% + 4.7% + 3.8%`) is spent converting database rows to JS objects and then stringifying them to JSON on every repeated read!

---

## 5. Implemented Stage 3 Optimizations

1. **Runtime Telemetry (`back-end/src/utils/runtime-metrics.ts` & `app.ts`):** Added `monitorEventLoopDelay`, V8 heap, RSS, and CPU telemetry at `GET /api/metrics/runtime`.
2. **Disabled ETag Hashing & `x-powered-by` (`back-end/src/app.ts`):** `app.set('etag', false)` eliminates synchronous SHA-1 hashing of every JSON payload (-48.3% serialization CPU in lab).
3. **Libuv Threadpool & Configurable Bcrypt Cost (`docker-compose.yml`, `authentication-service`, `users-service`):**
   - Set `UV_THREADPOOL_SIZE=8` (+63% parallel async `bcrypt` throughput; `33.96 req/s` at 25 VUs with `p95` Event Loop Delay = `10.95ms`).
   - Made `BCRYPT_ROUNDS` configurable (default `10`, OWASP-compliant, 4x lower CPU cost for new accounts/resets while keeping full backwards compatibility with existing `$2b$12$` hashes).
4. **Parallel Geocoding & Bounded Geocode Cache (`back-end/src/services/ride-service/maps-provider.ts`):**
   - Replaced sequential origin/destination Nominatim calls with `Promise.all`.
   - Bounded `geocodeCache` to `1,000` entries with a `30-minute` TTL to prevent unbounded heap growth.
5. **Nginx Keep-Alive Upstream & Gzip (`nginx/nginx.conf`):**
   - Configured `upstream node_backend { server node:5000; keepalive 32; }` with HTTP/1.1 keep-alive and `gzip` level 4 for `application/json`.

### End-to-End Impact (Stage 3 Mixed Baseline vs Stage 2)
- **Throughput:** `61.63 req/s` → **`63.60 req/s`** (+3.2% even with a larger ride table).
- **Overall `p95`:** `356.70 ms` → **`349.53 ms`**.
- **`PATCH /api/ride/confirm` `p95` / `p99`:** `154.17ms / 462.53ms` → **`133.56ms / 164.75ms` (-64.4% p99!)**.
- **`POST /api/auth/sign-in` `p95` / `p99`:** `421.84ms / 1,010ms` → **`379.04ms / 419.83ms` (-58.4% p99!)**.
- **Clear Next Step for Stage 4:** Because **62.9% of active Node.js CPU** is spent in Prisma hydration + `JSON.stringify` + GC on repeated reads, caching **pre-serialized JSON payloads in Redis** will bypass PostgreSQL, Prisma, *and* `JSON.stringify` simultaneously!
