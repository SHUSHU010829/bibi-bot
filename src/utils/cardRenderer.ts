// 共用 render 介面：所有需要 satori + resvg 的卡片都呼叫 renderCard，
// 內部把工作丟到 worker thread 處理，主執行緒不會被 CPU 阻塞。
//
// 也提供共用的 fetchAvatarDataUri（含短 timeout + LRU cache），
// 避免各 generator 各自實作、各自吃 8 秒 timeout。

import path = require("path");
import { Worker } from "worker_threads";
import axios from "axios";

import LruCache = require("./lruCache");
import logger = require("./logger");

interface PendingEntry {
  resolve: (buf: Buffer) => void;
  reject: (err: Error) => void;
  timer: NodeJS.Timeout | null;
}

// ─── render worker（常駐 + lazy） ────────────────────────────────────────
let worker: Worker | null = null;
let nextId = 1;
const pending = new Map<number, PendingEntry>();

// Worker hang 時不能讓上層永遠等。超過這個時間直接拒絕這一張卡。
//
// 逾時不等於 worker 壞掉：最常見的原因是卡片裡的 emoji 要跟 CDN 要圖（見
// satoriEmoji.js），那是 IO 慢而不是執行緒卡死。以前每次逾時都 terminate，
// 等於把已經暖好的字型快取丟掉，下一張卡又從冷啟算起，CDN 不健康期間會連續
// 好幾張卡沒圖。改成連續逾時到門檻才回收，真的卡死的 worker 一樣收得掉。
const RENDER_TIMEOUT_MS = 4000;
const MAX_CONSECUTIVE_TIMEOUTS = 3;
let consecutiveTimeouts = 0;

function killWorker(reason: string) {
  if (!worker) return;
  const dead = worker;
  worker = null;
  try {
    dead.removeAllListeners();
    dead.terminate();
  } catch (_) { /* noop */ }
  if (reason) {
    for (const entry of pending.values()) {
      entry.reject(new Error(reason));
    }
    pending.clear();
  }
}

function getWorker() {
  if (worker) return worker;
  worker = new Worker(path.join(__dirname, "cardRenderWorker.js"));
  worker.on("message", (msg: { id: number; ok: boolean; buf?: Buffer | Uint8Array; error?: string; stack?: string }) => {
    const entry = pending.get(msg.id);
    if (!entry) return;
    pending.delete(msg.id);
    if (entry.timer) clearTimeout(entry.timer);
    if (msg.ok) {
      // 跨 worker postMessage 後 Node Buffer 會降級成 Uint8Array，
      // discord.js 的 resolveFile 只認 Buffer / string / stream，要包回去。
      const buf = Buffer.isBuffer(msg.buf) ? msg.buf : Buffer.from(msg.buf!);
      consecutiveTimeouts = 0;
      entry.resolve(buf);
    } else {
      const err = new Error(msg.error || "card render worker error");
      if (msg.stack) err.stack = msg.stack;
      entry.reject(err);
    }
  });
  worker.on("error", (err: Error) => {
    for (const entry of pending.values()) {
      if (entry.timer) clearTimeout(entry.timer);
      entry.reject(err);
    }
    pending.clear();
    worker = null;
  });
  worker.on("exit", (code: number) => {
    if (code !== 0) {
      const err = new Error(`card render worker exited with code ${code}`);
      for (const entry of pending.values()) {
        if (entry.timer) clearTimeout(entry.timer);
        entry.reject(err);
      }
      pending.clear();
    }
    worker = null;
  });
  return worker;
}

function renderCard({
  markup,
  width,
  height,
}: {
  markup: string;
  width: number;
  height: number;
}): Promise<Buffer> {
  const w = getWorker();
  const id = nextId++;
  return new Promise<Buffer>((resolve, reject) => {
    const entry: PendingEntry = { resolve, reject, timer: null };
    pending.set(id, entry);
    entry.timer = setTimeout(() => {
      if (!pending.has(id)) return;
      pending.delete(id);
      consecutiveTimeouts++;
      reject(new Error("card render timeout"));
      // 連續逾時代表 worker 很可能真的卡死（不是單純 CDN 慢），這時才回收，
      // 並把還在等的工作一起拒絕，免得排在已死的 worker 後面繼續累積。
      if (consecutiveTimeouts >= MAX_CONSECUTIVE_TIMEOUTS) {
        consecutiveTimeouts = 0;
        logger.warn(
          `card render worker 連續逾時 ${MAX_CONSECUTIVE_TIMEOUTS} 次，terminate 重啟`
        );
        killWorker("card render timeout, worker terminated");
      }
    }, RENDER_TIMEOUT_MS);
    w.postMessage({ id, payload: { markup, width, height } });
  });
}

// ─── avatar 抓取 + cache ────────────────────────────────────────────────
// 縮短 timeout（原本各檔案 5~8s，避免單一玩家的慢 CDN 拖垮其他互動），
// 並做 in-memory cache：同一 URL 短時間內不再抓。
const AVATAR_CACHE = new LruCache<string, { uri: string; at: number }>(512);
const AVATAR_TTL_MS = 10 * 60 * 1000; // 10 分鐘
const AVATAR_TIMEOUT_MS = 3000;

function detectImageMime(buffer: Buffer, contentType: string | undefined) {
  if (buffer && buffer.length >= 4) {
    if (
      buffer[0] === 0x89 &&
      buffer[1] === 0x50 &&
      buffer[2] === 0x4e &&
      buffer[3] === 0x47
    ) {
      return "image/png";
    }
    if (buffer[0] === 0xff && buffer[1] === 0xd8 && buffer[2] === 0xff) {
      return "image/jpeg";
    }
    if (
      buffer.length >= 12 &&
      buffer[0] === 0x52 &&
      buffer[1] === 0x49 &&
      buffer[2] === 0x46 &&
      buffer[3] === 0x46 &&
      buffer[8] === 0x57 &&
      buffer[9] === 0x45 &&
      buffer[10] === 0x42 &&
      buffer[11] === 0x50
    ) {
      return "image/webp";
    }
  }
  if (contentType) {
    const ct = contentType.toLowerCase();
    if (ct.includes("image/png")) return "image/png";
    if (ct.includes("image/jpeg") || ct.includes("image/jpg")) return "image/jpeg";
    if (ct.includes("image/webp")) return "image/webp";
  }
  return null;
}

async function fetchAvatarDataUri(url: string | null | undefined) {
  if (!url) return null;
  const now = Date.now();
  const cached = AVATAR_CACHE.get(url);
  if (cached && now - cached.at < AVATAR_TTL_MS) return cached.uri;

  try {
    const res = await axios.get(url, {
      responseType: "arraybuffer",
      timeout: AVATAR_TIMEOUT_MS,
    });
    const buffer = Buffer.from(res.data);
    const contentType = res.headers?.["content-type"];
    const mime = detectImageMime(
      buffer,
      typeof contentType === "string" ? contentType : undefined,
    );
    if (!mime) return null;
    const uri = `data:${mime};base64,${buffer.toString("base64")}`;
    AVATAR_CACHE.set(url, { uri, at: now });
    return uri;
  } catch (_) {
    return null;
  }
}

// 啟動時先算一張極小的卡，把 worker 起起來、字型（約 12MB）讀進去並讓 satori
// 解析完。不暖機的話第一個玩家會自己付這筆冷啟成本，在小機器上有機會吃掉
// RENDER_TIMEOUT_MS 的一大半，再疊上 emoji 抓取就剛好逾時。
async function warmUp() {
  const markup =
    "<div style=\"display:flex;width:8px;height:8px;background:#000;\"></div>";
  await renderCard({ markup, width: 8, height: 8 });
}

export { renderCard, fetchAvatarDataUri, warmUp };