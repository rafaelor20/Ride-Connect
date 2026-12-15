import { monitorEventLoopDelay, IntervalHistogram } from 'perf_hooks';
import v8 from 'v8';

let histogram: IntervalHistogram | null = null;
const startedAt = Date.now();

export function startRuntimeMonitor(): void {
  if (histogram) return;
  histogram = monitorEventLoopDelay({ resolution: 10 });
  histogram.enable();
}

export function stopRuntimeMonitor(): void {
  if (!histogram) return;
  histogram.disable();
  histogram = null;
}

export function resetRuntimeMonitor(): void {
  histogram?.reset();
}

function nsToMs(ns: number): number {
  if (!Number.isFinite(ns) || ns < 0) return 0;
  return Number((ns / 1e6).toFixed(3));
}

export function getRuntimeMetrics() {
  const mem = process.memoryUsage();
  const heap = v8.getHeapStatistics();
  const cpu = process.cpuUsage();

  return {
    uptimeSeconds: Number(((Date.now() - startedAt) / 1000).toFixed(1)),
    nodeVersion: process.version,
    uvThreadpoolSize: Number(process.env.UV_THREADPOOL_SIZE || 4),
    eventLoopDelayMs: histogram
      ? {
          min: nsToMs(histogram.min),
          mean: nsToMs(histogram.mean),
          p50: nsToMs(histogram.percentile(50)),
          p95: nsToMs(histogram.percentile(95)),
          p99: nsToMs(histogram.percentile(99)),
          max: nsToMs(histogram.max),
        }
      : null,
    memoryMb: {
      rss: Number((mem.rss / 1024 / 1024).toFixed(2)),
      heapTotal: Number((mem.heapTotal / 1024 / 1024).toFixed(2)),
      heapUsed: Number((mem.heapUsed / 1024 / 1024).toFixed(2)),
      external: Number((mem.external / 1024 / 1024).toFixed(2)),
      arrayBuffers: Number((mem.arrayBuffers / 1024 / 1024).toFixed(2)),
      heapSizeLimit: Number((heap.heap_size_limit / 1024 / 1024).toFixed(2)),
    },
    cpuUsageMs: {
      user: Number((cpu.user / 1000).toFixed(1)),
      system: Number((cpu.system / 1000).toFixed(1)),
    },
  };
}
