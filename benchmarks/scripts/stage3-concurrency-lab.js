/**
 * Stage 3 Controlled Lab Benchmark:
 * 1) Synchronous bcrypt.compareSync vs Async bcrypt.compare (UV_THREADPOOL_SIZE=4 vs 8) vs Worker Threads
 * 2) Cost factor 12 vs Cost factor 10
 * 3) Large JSON payload serialization & ETag SHA-1 hashing impact on Event Loop Delay
 *
 * Run inside the Node 20 container (which has compiled bcrypt native addon):
 *   node /lab/stage3-concurrency-lab.js
 */
const { performance, monitorEventLoopDelay } = require('perf_hooks');
const { Worker, isMainThread, parentPort, workerData } = require('worker_threads');
const crypto = require('crypto');
const bcrypt = require('/usr/src/node_modules/bcrypt');

if (!isMainThread) {
  if (workerData.task === 'bcrypt') {
    const ok = bcrypt.compareSync(workerData.password, workerData.hash);
    parentPort.postMessage(ok);
  } else if (workerData.task === 'json_and_hash') {
    const serialized = JSON.stringify(workerData.payload);
    const digest = crypto.createHash('sha1').update(serialized).digest('base64');
    parentPort.postMessage({ bytes: serialized.length, digest });
  }
  process.exit(0);
}

function nsToMs(ns) {
  return Number((ns / 1e6).toFixed(2));
}

async function measureWithELDelay(name, fn) {
  const h = monitorEventLoopDelay({ resolution: 10 });
  h.enable();
  const memBefore = process.memoryUsage().heapUsed;
  const start = performance.now();
  await fn();
  const elapsedMs = Number((performance.now() - start).toFixed(2));
  const memAfter = process.memoryUsage().heapUsed;
  h.disable();
  return {
    experiment: name,
    elapsedMs,
    elDelayP50Ms: nsToMs(h.percentile(50)),
    elDelayP95Ms: nsToMs(h.percentile(95)),
    elDelayMaxMs: nsToMs(h.max),
    heapDeltaMb: Number(((memAfter - memBefore) / 1024 / 1024).toFixed(2)),
  };
}

function runInWorker(data) {
  return new Promise((resolve, reject) => {
    const w = new Worker(__filename, { workerData: data });
    w.on('message', resolve);
    w.on('error', reject);
  });
}

(async () => {
  const password = 'qwerasdf';
  const hash12 = await bcrypt.hash(password, 12);
  const hash10 = await bcrypt.hash(password, 10);
  const N = 16;

  // Build synthetic 1,500-ride payload (~340 KB JSON, matching GET /api/ride)
  const bigPayload = {
    rides: Array.from({ length: 1500 }, (_, i) => ({
      id: i + 1,
      customerId: 1,
      driverId: (i % 8) + 1,
      originId: 1,
      destinationId: 2,
      distanceInKm: 15,
      durationInSec: 900,
      valueInCents: 1850,
      createdAt: '2026-12-10T12:00:00.000Z',
      updatedAt: '2026-12-10T12:00:00.000Z',
      driver: { name: 'Jane Smith' },
      origin: { address: 'Av. Paulista, 1000, São Paulo - SP, Brasil' },
      destination: { address: 'Parque Ibirapuera, São Paulo - SP, Brasil' },
    })),
  };

  const results = [];

  // 1. Sync bcrypt(12) x 16 on main Event Loop thread
  results.push(
    await measureWithELDelay(`sync_bcrypt_12_x${N}`, async () => {
      for (let i = 0; i < N; i++) {
        bcrypt.compareSync(password, hash12);
      }
    }),
  );

  // 2. Async bcrypt(12) x 16 concurrent on libuv threadpool
  results.push(
    await measureWithELDelay(`async_bcrypt_12_x${N}_pool${process.env.UV_THREADPOOL_SIZE || 4}`, async () => {
      await Promise.all(Array.from({ length: N }, () => bcrypt.compare(password, hash12)));
    }),
  );

  // 3. Async bcrypt(10) x 16 concurrent on libuv threadpool
  results.push(
    await measureWithELDelay(`async_bcrypt_10_x${N}_pool${process.env.UV_THREADPOOL_SIZE || 4}`, async () => {
      await Promise.all(Array.from({ length: N }, () => bcrypt.compare(password, hash10)));
    }),
  );

  // 4. Worker Threads bcrypt(12) x 16 (spawning workers)
  results.push(
    await measureWithELDelay(`worker_threads_bcrypt_12_x${N}`, async () => {
      await Promise.all(
        Array.from({ length: N }, () => runInWorker({ task: 'bcrypt', password, hash: hash12 })),
      );
    }),
  );

  // 5. Large JSON serialization (1,500 rides ~340KB) + Express ETag SHA-1 x 50 on main thread
  results.push(
    await measureWithELDelay('main_thread_json_1500_with_etag_x50', async () => {
      for (let i = 0; i < 50; i++) {
        const s = JSON.stringify(bigPayload);
        crypto.createHash('sha1').update(s).digest('base64');
      }
    }),
  );

  // 6. Large JSON serialization (1,500 rides ~340KB) WITHOUT ETag x 50 on main thread
  results.push(
    await measureWithELDelay('main_thread_json_1500_no_etag_x50', async () => {
      for (let i = 0; i < 50; i++) {
        JSON.stringify(bigPayload);
      }
    }),
  );

  // 7. Paginated JSON serialization (50 rides ~11KB) WITHOUT ETag x 50 on main thread
  const paginatedPayload = { rides: bigPayload.rides.slice(0, 50) };
  results.push(
    await measureWithELDelay('main_thread_json_50_paginated_x50', async () => {
      for (let i = 0; i < 50; i++) {
        JSON.stringify(paginatedPayload);
      }
    }),
  );

  // 8. Worker Threads for large JSON serialization (demonstrates structured-clone IPC overhead!)
  results.push(
    await measureWithELDelay('worker_threads_json_1500_x8', async () => {
      await Promise.all(
        Array.from({ length: 8 }, () => runInWorker({ task: 'json_and_hash', payload: bigPayload })),
      );
    }),
  );

  console.log(JSON.stringify({ uvThreadpoolSize: Number(process.env.UV_THREADPOOL_SIZE || 4), results }, null, 2));
})();
