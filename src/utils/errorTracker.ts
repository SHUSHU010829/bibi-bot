// 簡易 in-memory 失敗計數器：用 source 標籤分群，方便 /diagnostics 端點觀察
// 哪個服務在最近一段時間內噴了多少錯誤。
//
// 用法：
//   const { trackError, trackSuccess } = require("../utils/errorTracker");
//   trackError("vote-button", err, { userId });
//
// 注意：純 in-memory，重啟即清空；要長期觀察請改接 Prometheus。

const WINDOW_MS = 5 * 60 * 1000; // 最近 5 分鐘

interface ErrorEntry {
  ts: number;
  message: string;
}

interface LastError {
  message: string;
  stack?: string;
  meta: unknown;
}

interface SourceStats {
  total: number;
  successTotal: number;
  recent: ErrorEntry[];
  successRecent: number[];
  lastError: LastError | null;
  lastErrorAt: number | null;
}

export interface SourceSnapshot {
  errorsTotal: number;
  errorsLastWindow: number;
  successTotal: number;
  successLastWindow: number;
  lastErrorAt: number | null;
  lastError: { message: string; meta: unknown } | null;
}

const stats = new Map<string, SourceStats>();

function bucket(source: string): SourceStats {
  let s = stats.get(source);
  if (!s) {
    s = {
      total: 0,
      successTotal: 0,
      recent: [], // {ts, message}
      successRecent: [], // ts
      lastError: null,
      lastErrorAt: null,
    };
    stats.set(source, s);
  }
  return s;
}

function prune(arr: (ErrorEntry | number)[], now: number): void {
  while (arr.length) {
    const head = arr[0];
    const ts = typeof head === "number" ? head : head.ts;
    if (now - ts <= WINDOW_MS) break;
    arr.shift();
  }
}

export function trackError(
  source: string,
  err: unknown,
  meta?: unknown
): void {
  if (!source) return;
  const now = Date.now();
  const s = bucket(source);
  const e = err as { message?: string; stack?: string } | null;
  const message = e && e.message ? e.message : String(err);
  s.total += 1;
  s.recent.push({ ts: now, message });
  prune(s.recent, now);
  s.lastError = { message, stack: e?.stack, meta: meta || null };
  s.lastErrorAt = now;
}

export function trackSuccess(source: string): void {
  if (!source) return;
  const now = Date.now();
  const s = bucket(source);
  s.successTotal += 1;
  s.successRecent.push(now);
  prune(s.successRecent, now);
}

export function snapshot(): {
  windowMs: number;
  sources: Record<string, SourceSnapshot>;
} {
  const now = Date.now();
  const out: Record<string, SourceSnapshot> = {};
  for (const [source, s] of stats) {
    prune(s.recent, now);
    prune(s.successRecent, now);
    out[source] = {
      errorsTotal: s.total,
      errorsLastWindow: s.recent.length,
      successTotal: s.successTotal,
      successLastWindow: s.successRecent.length,
      lastErrorAt: s.lastErrorAt,
      lastError: s.lastError
        ? { message: s.lastError.message, meta: s.lastError.meta }
        : null,
    };
  }
  return { windowMs: WINDOW_MS, sources: out };
}

export function reset(): void {
  stats.clear();
}

