# Stage 5 — Concurrency & Consistency (Transactions, Locking & Idempotency)

> **Scope:** Investigation and remediation of duplicate ride confirmations, hot-driver booking races, signup TOCTOU races, locking strategy trade-offs (`none` vs `pessimistic FOR UPDATE` vs `optimistic CAS`), PostgreSQL deadlock reproduction/prevention, and automated concurrency integrity tests.

---

## 1. Concurrency & Consistency Vulnerabilities Identified

Auditing the original backend revealed **four data-integrity risks under concurrent load**:

1. **Duplicate Ride Bookings (Missing Idempotency):** `PATCH /api/ride/confirm` had no idempotency mechanism. Double-clicks or mobile network retries created duplicate `Ride`, `Origin`, and `Destination` rows for the exact same trip.
2. **Unprotected Multi-User Driver Contention:** Concurrent bookings targeting the same `Driver` executed read-then-write checks outside an atomic transaction, allowing lost updates and race conditions on driver state.
3. **TOCTOU Race on `POST /api/users`:** `userService.createUser` checked `findByEmail`, ran `bcrypt.hash` (~65–250ms), and then called `userRepository.create`. Simultaneous sign-ups with the same email bypassed `findByEmail` and failed with an unhandled Prisma `P2002` error (`400 Bad Request`) instead of clean `409 Conflict`.
4. **Non-Atomic Multi-Table Writes (Original Architecture):** Creating `Origin`, `Destination`, and `Ride` across 3 separate queries risked orphan address rows on mid-flight failures (remediated in Stage 2 and strengthened into an interactive transaction in Stage 5).

---

## 2. Implemented Architecture & Database Constraints

1. **Prisma Migration (`20261212144000_add_idempotency_and_driver_version`):**
   - Added `Ride.idempotencyKey String? @unique` (`CREATE UNIQUE INDEX "Ride_idempotencyKey_key" ON "Ride"("idempotencyKey")`). PostgreSQL treats `NULL`s as distinct, maintaining 100% backwards compatibility while atomically enforcing uniqueness on every provided key.
   - Added `Driver.version Int @default(0)` to support both optimistic CAS locking and monotonic booking-state verification.
2. **Transactional Booking & Configurable Lock Strategy (`back-end/src/repositories/ride-repository/index.ts`):**
   - Fast-path `findByIdempotencyKey` lookup before acquiring any DB lock.
   - Interactive `prisma.$transaction` wrapping driver lock (`SELECT id, "minKm", version FROM "Driver" WHERE id = $1 FOR UPDATE` in `pessimistic` mode, or CAS `UPDATE ... WHERE id = $1 AND version = $expected` with up to 6 jittered retries in `optimistic` mode), distance validation, `Driver.version` increment, and atomic nested creation of `Origin`, `Destination`, and `Ride`.
   - Atomic `P2002` race recovery: if two identical `Idempotency-Key` requests pass the fast-path simultaneously, PostgreSQL's `UNIQUE` index guarantees only **1** commits; losers catch `P2002`, verify `customerId` ownership (returning **`409 Conflict`** if another customer attempts to hijack the key), and return the original `rideId` with `X-Idempotency-Replayed: true`.
3. **HTTP Contract (`back-end/src/controllers/ride-controller.ts`):** Accepts optional `Idempotency-Key` header (or `idempotencyKey` body field), returns `X-Idempotency-Replayed: true` on replays, and maps `ConflictError` to `409 Conflict`.
4. **Atomic Signup Deduplication (`back-end/src/services/users-service/index.ts`):** Catches Prisma `P2002` on `Customer.email` and maps it cleanly to `DuplicatedEmailError` (`409 Conflict`).

---

## 3. Experiment 5A: 30 Simultaneous Duplicate Ride Confirmations

We fired **30 concurrent `PATCH /api/ride/confirm` requests** for the exact same trip, first without `Idempotency-Key` and then with a shared `Idempotency-Key`:

| Scenario (30 Simultaneous Requests) | HTTP Statuses | Replayed (`X-Idempotency-Replayed`) | `Ride` Rows Inserted | `p50` (ms) | `p95` (ms) |
| --- | --- | ---: | ---: | ---: | ---: |
| **Without `Idempotency-Key`** | `30 × 200 OK` | 0 | **30 (29 duplicates!)** | 426.5 | 704.7 |
| **With `Idempotency-Key`** | `30 × 200 OK` | **29** | **1 (0 duplicates!)** | **119.1 (-72.1%)** | **165.1 (-76.6%)** |

> **Result:** Idempotency keys completely eliminated duplicate bookings **and** reduced `p95` latency by **76.6%** because duplicate callers short-circuit on the unique index instead of writing redundant rows and invalidating caches.

---

## 4. Experiment 5B: Locking Strategy Comparison (30 Concurrent Bookings on Driver #1)

We benchmarked **30 simultaneous distinct ride confirmations** targeting the same hot row (`Driver.id = 1`) across all three strategies via `LOCK_STRATEGY`:

| Lock Strategy | Total Wall Time (ms) | `p50` (ms) | `p95` (ms) | `max` (ms) | HTTP Statuses | `Driver.version` Delta | `Ride` Rows Inserted | Integrity Assessment |
| --- | ---: | ---: | ---: | ---: | --- | ---: | ---: | --- |
| `none` (no row lock) | 315.8 | 264.0 | 299.4 | 311.7 | `30 × 200` | `0` (untracked) | 30 | **Unsafe** — no driver-level serialization; vulnerable to double-booking/lost updates |
| **`pessimistic` (`FOR UPDATE`)** | 513.7 | 334.5 | 487.1 | 503.4 | **`30 × 200` (100%)** | **`30`** | **`30`** | **Recommended** — 100% consistency, 0 conflicts, 0 retries |
| `optimistic` (CAS + 6 retries) | 458.0 | 284.8 | 439.9 | 450.8 | `26 × 200`, **`4 × 409`** | `26` | `26` | Consistent, but **13.3% request rejection** under 30x hot-row contention |

```mermaid
xychart-beta
    title "30 Concurrent Bookings on Same Driver: p50 vs p95 Latency (ms)"
    x-axis ["none (unsafe)", "pessimistic (FOR UPDATE)", "optimistic (CAS, 4x 409)"]
    y-axis "Latency (ms)" 0 --> 520
    bar [264.0, 334.5, 284.8]
    line [299.4, 487.1, 439.9]
```

**Strategy Selection Rationale:**
- **Pessimistic row locking (`SELECT ... FOR UPDATE`)** is chosen as the production default (`LOCK_STRATEGY=pessimistic`): because transactions are ultra-short (~3–5ms inside Postgres), row queueing completes all 30 concurrent bookings with **100% success rate (`0` conflicts)** and only ~150–180ms extra tail latency under extreme single-driver contention, avoiding client-visible `409` retries.
- **Optimistic locking** is superior only when contention on the same row is rare (<5% overlap) and long read-think-write workflows span multiple HTTP calls.

---

## 5. Experiment 5C: Deadlock Reproduction & Prevention in PostgreSQL

To validate deadlock behavior and prevention rules when locking multiple rows:
1. **Unordered Lock Acquisition (`TX1: Driver 1 → Driver 2`, `TX2: Driver 2 → Driver 1`):**
   - PostgreSQL immediately detected the circular wait after `deadlock_timeout` and aborted `TX1`:
     ```text
     ERROR:  deadlock detected
     DETAIL: Process 15605 waits for ShareLock on transaction 8469; blocked by process 15606.
             Process 15606 waits for ShareLock on transaction 8468; blocked by process 15605.
     CONTEXT: while locking tuple (0,2) in relation "Driver"
     ```
2. **Canonical Lock Ordering (`SELECT id FROM "Driver" WHERE id IN (1, 2) ORDER BY id ASC FOR UPDATE`):**
   - Both transactions committed cleanly (`COMMIT` / `COMMIT`, **0 deadlocks**).
3. **Rule Enforced in Ride-Connect:** `confirmRideTransactionally` locks at most **one** `Driver` row per transaction, making circular wait mathematically impossible; any future multi-entity lock MUST acquire locks in ascending primary-key order (`ORDER BY id ASC`).

---

## 6. Automated Integrity Test Suite (`back-end/tests/integration/concurrency.test.ts`)

All **9 Jest test suites (48/48 tests)** passed against PostgreSQL (`ride-connect-test`), including 4 dedicated concurrency proof tests:
1. **15 simultaneous `PATCH /ride/confirm` sharing one `Idempotency-Key`:** verified **1 `Ride` row**, **14× `X-Idempotency-Replayed: true`**, `Driver.version === 1`.
2. **Cross-customer `Idempotency-Key` collision:** verified **`409 Conflict`** and **0 extra rows**.
3. **20 simultaneous distinct confirmations for the same driver:** verified **20 `Ride` rows** and **`Driver.version === 20`** (zero lost updates).
4. **10 simultaneous `POST /users` with identical email:** verified **1× `201 Created`**, **9× `409 Conflict`**, **1 `Customer` row**, **0 unhandled errors**.
