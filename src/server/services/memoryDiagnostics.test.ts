import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  collectMemorySnapshot,
  startMemoryDiagnostics,
  type MemoryDiagnosticLogger,
  type MemorySnapshot,
} from './memoryDiagnostics.js';

describe('memoryDiagnostics', () => {
  afterEach(() => {
    vi.useRealTimers();
  });

  it('collects Node memory and cgroup v2 usage and oom counters', async () => {
    const files: Record<string, string> = {
      '/sys/fs/cgroup/memory.current': '400000000',
      '/sys/fs/cgroup/memory.max': '500000000',
      '/sys/fs/cgroup/memory.events': 'low 0\nhigh 0\nmax 2\noom 1\noom_kill 1\n',
    };
    const snapshot = await collectMemorySnapshot({
      readText: async (path) => files[path] ?? null,
      processMemoryUsage: () => ({
        rss: 300,
        heapUsed: 100,
        external: 20,
        arrayBuffers: 10,
      }),
    });

    expect(snapshot).toEqual({
      processRssBytes: 300,
      processHeapUsedBytes: 100,
      processExternalBytes: 20,
      processArrayBuffersBytes: 10,
      cgroupCurrentBytes: 400_000_000,
      cgroupLimitBytes: 500_000_000,
      cgroupOomEvents: 1,
      cgroupOomKillEvents: 1,
    });
  });

  it('falls back to cgroup v1 when v2 files are unavailable', async () => {
    const snapshot = await collectMemorySnapshot({
      readText: async (path) => ({
        '/sys/fs/cgroup/memory/memory.usage_in_bytes': '1200',
        '/sys/fs/cgroup/memory/memory.limit_in_bytes': '2400',
      })[path] ?? null,
      processMemoryUsage: () => ({
        rss: 3,
        heapUsed: 2,
        external: 1,
        arrayBuffers: 0,
      }),
    });

    expect(snapshot.cgroupCurrentBytes).toBe(1200);
    expect(snapshot.cgroupLimitBytes).toBe(2400);
    expect(snapshot.cgroupOomEvents).toBeNull();
  });

  it('logs samples, warns at 80%, and stops sampling when closed', async () => {
    vi.useFakeTimers();
    const logger: MemoryDiagnosticLogger = {
      info: vi.fn(),
      warn: vi.fn(),
    };
    const snapshot: MemorySnapshot = {
      processRssBytes: 450,
      processHeapUsedBytes: 200,
      processExternalBytes: 30,
      processArrayBuffersBytes: 10,
      cgroupCurrentBytes: 810,
      cgroupLimitBytes: 1000,
      cgroupOomEvents: 0,
      cgroupOomKillEvents: 0,
    };
    const stop = startMemoryDiagnostics(logger, 100, async () => snapshot);
    await vi.advanceTimersByTimeAsync(0);

    expect(logger.info).toHaveBeenCalledWith(
      expect.objectContaining({ event: 'memory_sample', processRssBytes: 450 }),
      'memory_sample',
    );
    expect(logger.warn).toHaveBeenCalledWith(
      expect.objectContaining({ event: 'memory_warning', cgroupUsageRatio: 0.81 }),
      'memory_warning',
    );

    stop();
    const callsAfterStop = vi.mocked(logger.info).mock.calls.length;
    await vi.advanceTimersByTimeAsync(500);
    expect(logger.info).toHaveBeenCalledTimes(callsAfterStop);
  });
});
