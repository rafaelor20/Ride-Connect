# Stage 7 — Resilience, Fault Injection & Recovery

> **Scope:** Hardening Ride-Connect against dependency failures (slow external APIs, PostgreSQL outages, Redis partial failures, and container restarts) using strict timeouts, exponential backoff with jitter, circuit breakers, readiness probes, graceful shutdown, and dynamic Nginx DNS resolution—verified through live chaos experiments. *(Note: Stage 6 Horizontal Scalability was intentionally skipped per project scope.)*

---

## 1. Failure Modes Identified in the Original Architecture

| Failure Scenario | Original Behavior | Production Risk |
| --- | --- | --- |
| Slow external Nominatim/OSRM | 5,000ms hardcoded timeout, no retry, no circuit breaker | Requests stall up to 15s (origin + dest + OSRM), exhausting sockets under outage |
| PostgreSQL unavailable | `/health` still returned `200 OK!`; `authenticateToken` threw `401 Unauthorized`; controllers threw `400 Bad Request` | Load balancers keep routing to broken pods; clients erroneously log users out (`401`) |
| Redis unavailable | Potential unhandled client errors if cache were added naively | Cache outage cascades into full API outage |
| Backend container restart/recreate | Nginx static `upstream` cached old container IP indefinitely | Permanent `502 Bad Gateway` until manual Nginx reload (observed directly in Stage 4!) |
| Container `SIGTERM` stop | No graceful HTTP/DB/Redis drain | Abruptly severed in-flight transactions & leaked sockets |

---

## 2. Implemented Resilience Controls

1. **Circuit Breaker & Retry with Jittered Exponential Backoff (`back-end/src/utils/resilience.ts`):**
   - Dedicated `CircuitBreaker` instances for `nominatim-geocoding` and `osrm-routing` (`CLOSED → OPEN → HALF_OPEN → CLOSED`, default `CB_FAILURE_THRESHOLD=3`, `CB_COOLDOWN_MS=15000`).
   - `withRetryBackoff` retries only transient failures (`ETIMEDOUT`, `ECONNRESET`, `ECONNABORTED`, `429`, `5xx`), never `4xx`, with full-jitter exponential backoff (`100ms–500ms`).
   - Tightened default external timeout to `EXTERNAL_API_TIMEOUT_MS=2500` (configurable).
   - Live breaker telemetry exposed at `GET /api/metrics/resilience`.
2. **Liveness vs Readiness Probes (`GET /health` & `GET /health/ready`):**
   - `GET /health`: fast liveness check (`200 OK!`).
   - `GET /health/ready`: runs `SELECT 1` on PostgreSQL (1,500ms timeout) and checks Redis readiness; returns **`503 Service Unavailable`** (`status: "unhealthy"`) if PostgreSQL is down, **`200 OK`** (`status: "degraded"`) if PostgreSQL is up and Redis is down, and **`200 OK`** (`status: "healthy"`) when all dependencies are healthy.
3. **Accurate `503 Service Unavailable` Classification:**
   - `isDatabaseUnavailableError` detects Prisma connectivity codes (`P1001`, `P1002`, `P1008`, `P1017`, `P2024`, `PrismaClientInitializationError`) across `authenticateToken`, `ride-service`, `ride-controller`, and `authentication-controller`, returning **`503 Service Unavailable`** with `Retry-After: 5` instead of false `401`/`400`.
4. **Graceful Shutdown (`back-end/src/server.ts`):**
   - Traps `SIGTERM` and `SIGINT`, stops accepting new connections (`server.close()`), drains active requests, closes Redis and Prisma connections cleanly, and configures `keepAliveTimeout=65s` / `headersTimeout=66s`.
5. **Dynamic Docker DNS & Upstream Timeouts (`nginx/nginx.conf`):**
   - Configured `resolver 127.0.0.11 valid=5s ipv6=off`, variable `proxy_pass $backend_upstream`, `proxy_connect_timeout 3s`, `proxy_read_timeout 15s`, and `proxy_next_upstream error timeout http_502 http_503` so Nginx auto-recovers after backend container restarts without manual intervention.

---

## 3. Live Fault-Injection Experiments

### 3.1 Experiment 7A: Artificial External Latency → Timeout, Retry & Circuit Breaker Self-Healing

We deployed a fault-injection HTTP mock (`ride_fault_mock`) injecting **2,000ms latency** on both Nominatim and OSRM while configuring `EXTERNAL_API_TIMEOUT_MS=600`, `EXTERNAL_API_MAX_RETRIES=1`, `CB_FAILURE_THRESHOLD=3`, `CB_COOLDOWN_MS=5000`, then sent sequential cold `POST /api/ride/estimate` requests:

| Request | External Mock State | HTTP Status | Latency (s) | Routing Fallback | Circuit Breaker State After Request |
| ---: | --- | :---: | ---: | --- | --- |
| #1 | Slow (2,000ms) | `200 OK` | 2.620s | `haversine` | Nominatim: 2 fails (`CLOSED`), OSRM: 1 fail (`CLOSED`) |
| #2 | Slow (2,000ms) | `200 OK` | 2.610s | `haversine` | Nominatim: **tripped `OPEN`** (4 fails), OSRM: 2 fails (`CLOSED`) |
| #3 | Slow (2,000ms) | `200 OK` | 1.299s | `haversine` | Nominatim: short-circuited; OSRM: **tripped `OPEN`** (3 fails) |
| #4 | Slow (2,000ms) | `200 OK` | **0.028s** | `haversine` | **Both `OPEN` — short-circuited (-98.9% latency!)** |
| #5 | Slow (2,000ms) | `200 OK` | **0.024s** | `haversine` | **Both `OPEN` — short-circuited** |
| #6 | Slow (2,000ms) | `200 OK` | **0.027s** | `haversine` | **Both `OPEN` (`8` + `3` short-circuits total)** |
| #7 | Healed (fast) after 5.5s cooldown | `200 OK` | **0.018s** | **`osrm` (live)** | **Both `HALF_OPEN → CLOSED` (auto self-healed!)** |

```mermaid
xychart-beta
    title "POST /api/ride/estimate Latency Under 2s External Fault & Circuit Breaker (ms)"
    x-axis ["Req #1", "Req #2", "Req #3", "Req #4 (OPEN)", "Req #5 (OPEN)", "Req #6 (OPEN)", "Req #7 (HEALED)"]
    y-axis "Latency (ms)" 0 --> 2800
    bar [2620, 2610, 1299, 28, 24, 27, 18]
```

> **Result:** **100% availability (`7/7 HTTP 200`)** throughout a total external routing slowdown. Once both breakers tripped on Request #3, response latency plunged by **99.0% (`2,620ms → 24ms`)**, and both breakers automatically self-healed to `CLOSED` (`routing=osrm`) as soon as the cooldown elapsed and the upstream recovered.

### 3.2 Experiment 7B: PostgreSQL Full Outage & Auto-Recovery

With `ride_connect_db` stopped (`docker stop ride_connect_db`):
- `GET /api/health` (liveness): **`200 OK!`**
- `GET /api/health/ready` (readiness): **`503 Service Unavailable`** (`status: "unhealthy"`, `postgres: "down"`, `redis: "up"`)
- **Cached read `GET /api/ride?limit=5`:** **`200 OK` in `7.4 ms`** — served cleanly from Redis cache while PostgreSQL was completely offline!
- Uncached read `GET /api/ride?driver_id=7&limit=3`: **`503 Service Unavailable`** (`Database temporarily unavailable. Please retry shortly.`) — **no false `401` logout or `400` error!**
- Write `PATCH /api/ride/confirm`: **`503 Service Unavailable`**
- **Recovery (`docker start ride_connect_db`):** Prisma connection pool reconnected automatically in **`1,154 ms`** with **zero Node.js container restart**; `/health/ready` returned `200 healthy` and `PATCH /api/ride/confirm` immediately returned `200 OK`.

### 3.3 Experiment 7C: Redis Partial Failure & Graceful Degradation

With `ride_connect_redis` stopped (`docker stop ride_connect_redis`):
- `GET /api/health/ready`: **`200 OK`** (`status: "degraded"`, `postgres: "up"`, `redis: "down"`)
- `GET /api/ride?limit=5`: **`200 OK`** (`X-Cache: BYPASS`, `21.5 ms`) — seamlessly fell back to PostgreSQL!
- `PATCH /api/ride/confirm`: **`200 OK`** — **0% error rate during complete cache loss!**
- **Recovery (`docker start ride_connect_redis`):** `redis` client auto-reconnected in **`1,009 ms`** and `/health/ready` returned to `status: "healthy"`.

### 3.4 Experiment 7D: Backend Container Recreate & Nginx Auto-Recovery

Recreated `ride_connect_node` (`docker compose up -d --force-recreate node`) **without restarting `ride_connect_nginx`** while polling `/api/health` every 500ms:
- **Failed probes during restart window:** `3` (~1.5s active HTTP gap inside the container boot/migrate/seed cycle; total recreate window `15.5s`)
- **Nginx automatic recovery without manual restart:** **Verified (`200 OK` on `/api/health` and `/api/health/ready`)** — permanently fixing the Stage 4 stale-upstream `502` failure mode.

---

## 4. Automated Test Verification

All **10 Jest test suites (52/52 tests)** passed, including 4 new resilience unit tests in `back-end/tests/unit/resilience.test.ts` validating `CLOSED → OPEN → HALF_OPEN → CLOSED`, `HALF_OPEN → OPEN` re-trip, transient retry/backoff vs non-retryable `4xx`, and Prisma `503` error classification.
