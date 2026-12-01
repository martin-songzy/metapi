import { readFile } from 'node:fs/promises';

const MEMORY_SAMPLE_INTERVAL_MS = 30_000;
const MEMORY_WARNING_RATIO = 0.8;

export interface MemoryDiagnosticLogger {
  info(fields: Record<string, number | string | null>, message: string): void;
  warn(fields: Record<string, number | string | null>, message: string): void;
}

export interface MemorySnapshot {
  processRssBytes: number;
  processHeapUsedBytes: number;
  processExternalBytes: number;
  processArrayBuffersBytes: number;
  cgroupCurrentBytes: number | null;
  cgroupLimitBytes: number | null;
  cgroupOomEvents: number | null;
  cgroupOomKillEvents: number | null;
}

type ReadText = (path: string) => Promise<string | null>;
type ProcessMemoryUsage = () => Pick<NodeJS.MemoryUsage, 'rss' | 'heapUsed' | 'external' | 'arrayBuffers'>;

async function readTextFile(path: string): Promise<string | null> {
  try {
    return await readFile(path, 'utf8');
  } catch {
    return null;
  }
}

function parseBytes(value: string | null): number | null {
  if (value === null) return null;
  const trimmed = value.trim();
  if (trimmed === '' || trimmed === 'max') return null;
  const parsed = Number(trimmed);
  return Number.isSafeInteger(parsed) && parsed >= 0 ? parsed : null;
}

function parseEventCount(events: string | null, name: string): number | null {
  if (events === null) return null;
  const match = events.match(new RegExp(`(?:^|\\n)${name}\\s+(\\d+)(?:\\n|$)`));
  if (!match) return null;
  const value = Number(match[1]);
  return Number.isSafeInteger(value) ? value : null;
}

export async function collectMemorySnapshot(options: {
  readText?: ReadText;
  processMemoryUsage?: ProcessMemoryUsage;
} = {}): Promise<MemorySnapshot> {
  const read = options.readText ?? readTextFile;
  const usage = (options.processMemoryUsage ?? process.memoryUsage)();

  const [v2Current, v2Limit, v2Events] = await Promise.all([
    read('/sys/fs/cgroup/memory.current'),
    read('/sys/fs/cgroup/memory.max'),
    read('/sys/fs/cgroup/memory.events'),
  ]);

  let cgroupCurrentBytes = parseBytes(v2Current);
  let cgroupLimitBytes = parseBytes(v2Limit);
  let cgroupOomEvents = parseEventCount(v2Events, 'oom');
  let cgroupOomKillEvents = parseEventCount(v2Events, 'oom_kill');

  if (cgroupCurrentBytes === null && cgroupLimitBytes === null) {
    const [v1Current, v1Limit] = await Promise.all([
      read('/sys/fs/cgroup/memory/memory.usage_in_bytes'),
      read('/sys/fs/cgroup/memory/memory.limit_in_bytes'),
    ]);
    cgroupCurrentBytes = parseBytes(v1Current);
    cgroupLimitBytes = parseBytes(v1Limit);
  }

  return {
    processRssBytes: usage.rss,
    processHeapUsedBytes: usage.heapUsed,
    processExternalBytes: usage.external,
    processArrayBuffersBytes: usage.arrayBuffers,
    cgroupCurrentBytes,
    cgroupLimitBytes,
    cgroupOomEvents,
    cgroupOomKillEvents,
  };
}

export function startMemoryDiagnostics(
  logger: MemoryDiagnosticLogger,
  intervalMs = MEMORY_SAMPLE_INTERVAL_MS,
  collectSnapshot: () => Promise<MemorySnapshot> = collectMemorySnapshot,
): () => void {
  let stopped = false;
  let sampling = false;

  const sample = async () => {
    if (stopped || sampling) return;
    sampling = true;
    try {
      const snapshot = await collectSnapshot();
      logger.info({ event: 'memory_sample', ...snapshot }, 'memory_sample');

      const ratio = snapshot.cgroupCurrentBytes !== null
        && snapshot.cgroupLimitBytes !== null
        && snapshot.cgroupLimitBytes > 0
        ? snapshot.cgroupCurrentBytes / snapshot.cgroupLimitBytes
        : null;
      if (ratio !== null && ratio >= MEMORY_WARNING_RATIO) {
        logger.warn({
          event: 'memory_warning',
          cgroupUsageRatio: Number(ratio.toFixed(3)),
          ...snapshot,
        }, 'memory_warning');
      }
    } catch (error) {
      logger.warn({
        event: 'memory_sample_error',
        error: error instanceof Error ? error.message : String(error),
      }, 'memory_sample_error');
    } finally {
      sampling = false;
    }
  };

  void sample();
  const timer = setInterval(() => { void sample(); }, intervalMs);
  timer.unref?.();

  return () => {
    stopped = true;
    clearInterval(timer);
  };
}
