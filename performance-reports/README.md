# Ride-Connect Performance & Reliability Engineering Reports

This directory contains the stage-by-stage performance engineering, concurrency, caching, and resilience reports produced for the **Ride-Connect** platform (`nginx` + `Node.js/Express/Prisma` + `PostgreSQL 17` + `Redis 7`), following the roadmap in `prompt.md`.

> **Note:** Stage 6 (Horizontal Scalability / Multi-Replica) was intentionally skipped per project instructions and reserved for future Kubernetes adoption.

## Reports Index

| Stage | Report | Focus & Headline Outcome |
| :---: | --- | --- |
| **1** | [Stage 1 — Establishing the Baseline](./stage-1-baseline.md) | Unmodified baseline (`53.7–65.7 req/s` mixed ceiling, `10 VU` latency knee, `558%` Node CPU, `81.1M` PG sequential tuple reads) |
| **2** | [Stage 2 — Database Engineering](./stage-2-database-engineering.md) | `EXPLAIN (ANALYZE, BUFFERS)`, `pg_stat_statements`, pool sizing (`2/5/15/30 -> 10`), 8 B-Tree indexes, eliminated double auth (`-87.6%` `Session` SQL time, `0` seq scans) & over-fetching (`-34.1%` estimate avg) |
| **3** | [Stage 3 — Node.js & Concurrency](./stage-3-nodejs-concurrency.md) | V8 `--cpu-prof` (`62.9%` active CPU in `JSON.stringify` + Prisma hydration + GC), live Event Loop Delay, Sync vs Async (`UV_THREADPOOL_SIZE=8`) vs Worker Threads evaluation, ETag disable & Nginx gzip |
| **4** | [Stage 4 — Caching & Query Reduction (Redis)](./stage-4-caching-redis.md) | Redis 7 cache-aside with pre-serialized JSON, O(1) version invalidation, and single-flight stampede protection (`+707%` `/estimate`, `+437%` `/ride`, `50 -> 1` DB query on cold stampede) |
| **5** | [Stage 5 — Concurrency & Consistency](./stage-5-concurrency-consistency.md) | `Idempotency-Key` (`UNIQUE` constraint: `30 -> 1` row, `-76.6%` p95), locking comparison (`none` vs `pessimistic FOR UPDATE` vs `optimistic CAS`), deadlock lab, 4 automated concurrency tests |
| **6** | *Skipped* | Horizontal scalability deferred until Kubernetes rollout |
| **7** | [Stage 7 — Resilience & Recovery](./stage-7-resilience.md) | Circuit breaker (`-99%` latency under 2s external fault, auto self-heal), PostgreSQL outage (`503` + Redis cached read survival + `1.15s` auto-recovery), Redis degraded mode, Nginx dynamic DNS recovery |
| **8** | [Stage 8 — Final Benchmark & Case Study](./stage-8-final-benchmark.md) | Complete apples-to-apples Before vs After study (**2.0x–2.3x** mixed RPS, **3.6x–8.1x** read/estimate RPS, **-46% to -96%** tail latency, **-93.1%** DB tuple reads, **0.00%** errors) |

## Reproducible Artifacts

- **k6 Load Test Scripts:** `benchmarks/k6/` (`smoke.js`, `baseline.js`, `stress.js`, `step-vu.js`)
- **Dataset & Telemetry Scripts:** `benchmarks/scripts/` (`seed-benchmark-data.sql`, `collect-metrics.sh`, `stage3-concurrency-lab.js`)
- **Automated Backend Test Suite:** `back-end/tests/` (**10 suites, 52/52 tests passing**, including `cache-service.test.ts`, `concurrency.test.ts`, and `resilience.test.ts`)
