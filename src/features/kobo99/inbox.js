const axios = require("axios");
const { DateTime } = require("luxon");

const { cycleOf } = require("./week");

const WEEKDAY_ZH = ["一", "二", "三", "四", "五", "六", "日"];
const MAX_ATTACHMENT_BYTES = 256 * 1024;

// 書單是 AI（Muse）整理後貼進頻道的，網址可能寫錯或被亂塞，只收 Kobo 自己的網域
const isHttps = (u) => {
  try {
    return new URL(u).protocol === "https:";
  } catch {
    return false;
  }
};
const hostOf = (u) => new URL(u).hostname.toLowerCase();

const cleanTwUrl = (u) => {
  if (typeof u !== "string" || !isHttps(u)) return null;
  const url = new URL(u);
  if (hostOf(u) !== "www.kobo.com" || !url.pathname.startsWith("/tw/")) return null;
  return url.toString();
};

const cleanCover = (u) => {
  if (typeof u !== "string" || !isHttps(u)) return null;
  const host = hostOf(u);
  const ok =
    host === "kobo-blog.transforms.svdcdn.com" ||
    host.endsWith(".kobo.com") ||
    host.endsWith(".kobobooks.com");
  return ok ? u : null;
};

const cleanText = (v, max) => {
  if (typeof v !== "string") return null;
  const t = v.trim();
  return t ? t.slice(0, max) : null;
};

/**
 * 驗證一本書。日期或書名不對就整本丟掉；網址不合格只清掉那個欄位。
 */
const normalizeBook = (raw, timezone) => {
  if (!raw || typeof raw !== "object") return null;
  if (typeof raw.date !== "string" || !/^\d{4}-\d{2}-\d{2}$/.test(raw.date)) return null;
  const dt = DateTime.fromISO(raw.date, { zone: timezone });
  if (!dt.isValid) return null;

  const title = cleanText(raw.title, 256);
  if (!title) return null;

  const [month, day] = [dt.month, dt.day];
  return {
    date: dt.toISODate(),
    month,
    day,
    weekday: WEEKDAY_ZH[dt.weekday - 1],
    title: title.replace(/^《|》$/g, ""),
    author: cleanText(raw.author, 300),
    publisher: cleanText(raw.publisher, 200),
    description: cleanText(raw.description, 4000),
    cover: cleanCover(raw.cover),
    twUrl: cleanTwUrl(raw.twUrl),
    hkUrl: null,
  };
};

// 接受 { books: [...] }、單本 { date, title, ... } 或 [...]
const booksFromPayload = (payload) => {
  if (Array.isArray(payload)) return payload;
  if (payload && Array.isArray(payload.books)) return payload.books;
  if (payload && payload.date && payload.title) return [payload];
  return [];
};

const parseJsonSafe = (text) => {
  try {
    return JSON.parse(text);
  } catch {
    return undefined;
  }
};

/**
 * 從訊息內容（```json 區塊或整段 JSON）和 .json 附件取出所有 JSON。
 */
const extractPayloads = async (message, { timeoutMs = 15000 } = {}) => {
  const payloads = [];
  const content = message.content || "";

  const blocks = [...content.matchAll(/```(?:json)?\s*([\s\S]*?)```/gi)].map((m) => m[1]);
  if (blocks.length === 0 && /^\s*[[{]/.test(content)) blocks.push(content);
  for (const b of blocks) {
    const parsed = parseJsonSafe(b.trim());
    if (parsed !== undefined) payloads.push(parsed);
  }

  for (const att of message.attachments?.values?.() || []) {
    if (!/\.json$/i.test(att.name || "") || att.size > MAX_ATTACHMENT_BYTES) continue;
    const res = await axios.get(att.url, { timeout: timeoutMs, responseType: "text" });
    const parsed = parseJsonSafe(res.data);
    if (parsed !== undefined) payloads.push(parsed);
  }
  return payloads;
};

/**
 * 解析一則訊息裡的書，依期別（週四～下週三）分組。
 */
const parseInboxMessage = async (message, { timezone, timeoutMs }) => {
  const payloads = await extractPayloads(message, { timeoutMs });
  const raw = payloads.flatMap(booksFromPayload);
  const books = raw.map((b) => normalizeBook(b, timezone)).filter(Boolean);

  const byCycle = new Map();
  for (const book of books) {
    const cycle = cycleOf(DateTime.fromISO(book.date, { zone: timezone }));
    if (!byCycle.has(cycle.id)) byCycle.set(cycle.id, { cycle, books: [] });
    byCycle.get(cycle.id).books.push(book);
  }
  return { found: payloads.length, rawCount: raw.length, groups: [...byCycle.values()] };
};

module.exports = { parseInboxMessage, normalizeBook, booksFromPayload };
