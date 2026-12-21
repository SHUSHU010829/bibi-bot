const axios = require("axios");
const { DateTime } = require("luxon");

const { cycleOf } = require("./week");
const { resolveSource } = require("./sources");

const WEEKDAY_ZH = ["一", "二", "三", "四", "五", "六", "日"];
const MAX_ATTACHMENT_BYTES = 256 * 1024;

const cleanText = (v, max) => {
  if (typeof v !== "string") return null;
  const t = v.trim();
  return t ? t.slice(0, max) : null;
};

/**
 * 驗證一本書。日期或書名不對就整本丟掉；網址不合格只清掉那個欄位。
 * source 是 sources.js 的來源設定（Kobo / Readmoo），決定接受哪些網域。
 */
const normalizeBook = (raw, timezone, source = resolveSource()) => {
  if (!raw || typeof raw !== "object") return null;
  if (typeof raw.date !== "string" || !/^\d{4}-\d{2}-\d{2}$/.test(raw.date)) return null;
  const dt = DateTime.fromISO(raw.date, { zone: timezone });
  if (!dt.isValid) return null;

  const title = cleanText(raw.title, 256);
  if (!title) return null;

  // Readmoo 用 url；Kobo 舊格式用 twUrl，兩個都收
  const url = source.cleanUrl(raw.url) || source.cleanUrl(raw.twUrl);
  const [month, day] = [dt.month, dt.day];
  return {
    source: source.key,
    date: dt.toISODate(),
    month,
    day,
    weekday: WEEKDAY_ZH[dt.weekday - 1],
    title: title.replace(/^《|》$/g, ""),
    author: cleanText(raw.author, 300),
    publisher: cleanText(raw.publisher, 200),
    description: cleanText(raw.description, 4000),
    cover: source.cleanCover(raw.cover),
    url,
    twUrl: source.key === "kobo" ? url : null,
    hkUrl: null,
  };
};

// 接受 { books: [...] }、單本 { date, title, ... } 或 [...]。
// 外層 { source, books } 的 source 會套到沒寫 source 的每一本。
const booksFromPayload = (payload) => {
  if (Array.isArray(payload)) return payload;
  if (payload && Array.isArray(payload.books)) {
    if (payload.source === undefined) return payload.books;
    return payload.books.map((b) =>
      b && typeof b === "object" && b.source === undefined ? { ...b, source: payload.source } : b
    );
  }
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
 * 解析一則訊息裡的書，依來源和期別（週四～下週三）分組。
 * unknownSource 是 source 寫了但不認得的本數（不會存）。
 */
const parseInboxMessage = async (message, { timezone, timeoutMs }) => {
  const payloads = await extractPayloads(message, { timeoutMs });
  const raw = payloads.flatMap(booksFromPayload);

  let unknownSource = 0;
  const groups = new Map();
  for (const item of raw) {
    const source = resolveSource(item?.source);
    if (!source) {
      unknownSource += 1;
      continue;
    }
    const book = normalizeBook(item, timezone, source);
    if (!book) continue;
    const cycle = cycleOf(DateTime.fromISO(book.date, { zone: timezone }));
    const key = `${source.key}|${cycle.id}`;
    if (!groups.has(key)) groups.set(key, { source, cycle, books: [] });
    groups.get(key).books.push(book);
  }
  return { found: payloads.length, rawCount: raw.length, unknownSource, groups: [...groups.values()] };
};

module.exports = { parseInboxMessage, normalizeBook, booksFromPayload };
