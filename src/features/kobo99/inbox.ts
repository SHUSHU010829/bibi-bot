import axios from "axios";
import { DateTime } from "luxon";

import { cycleOf } from "./week";
import { resolveSource } from "./sources";
import type { SourceDef } from "./sources";
import type { Kobo99Book } from "../../types/db";
import type { Message } from "discord.js";

const WEEKDAY_ZH = ["一", "二", "三", "四", "五", "六", "日"];
const MAX_ATTACHMENT_BYTES = 256 * 1024;

/** 來源訊息裡的一本書，欄位全由 normalizeBook 驗證 */
type RawBook = Record<string, unknown>;

const cleanText = (v: unknown, max: number) => {
  if (typeof v !== "string") return null;
  const t = v.trim();
  return t ? t.slice(0, max) : null;
};

/**
 * 驗證一本書。日期或書名不對就整本丟掉；網址不合格只清掉那個欄位。
 * source 是 sources.js 的來源設定（Kobo / Readmoo），決定接受哪些網域。
 */
export const normalizeBook = (
  raw: unknown,
  timezone: string,
  // 不帶參數時 resolveSource() 一定回 Kobo，只有查不到名字的來源才會是 null
  source: SourceDef = resolveSource() as SourceDef,
) => {
  if (!raw || typeof raw !== "object") return null;
  const book = raw as Record<string, unknown>;
  if (typeof book.date !== "string" || !/^\d{4}-\d{2}-\d{2}$/.test(book.date))
    return null;
  const dt = DateTime.fromISO(book.date, { zone: timezone });
  if (!dt.isValid) return null;

  const title = cleanText(book.title, 256);
  if (!title) return null;

  // Readmoo 用 url；Kobo 舊格式用 twUrl，兩個都收
  const url = source.cleanUrl(book.url) || source.cleanUrl(book.twUrl);
  const [month, day] = [dt.month, dt.day];
  return {
    source: source.key,
    date: dt.toISODate(),
    month,
    day,
    weekday: WEEKDAY_ZH[dt.weekday - 1],
    title: title.replace(/^《|》$/g, ""),
    author: cleanText(book.author, 300),
    publisher: cleanText(book.publisher, 200),
    description: cleanText(book.description, 4000),
    cover: source.cleanCover(book.cover),
    url,
    twUrl: source.key === "kobo" ? url : null,
    hkUrl: null,
  };
};

// 接受 { books: [...] }、單本 { date, title, ... } 或 [...]。
// 外層 { source, books } 的 source 會套到沒寫 source 的每一本。
export const booksFromPayload = (payload: unknown): RawBook[] => {
  if (Array.isArray(payload)) return payload;
  const obj = (payload || {}) as { books?: unknown; source?: unknown; date?: unknown; title?: unknown };
  if (Array.isArray(obj.books)) {
    if (obj.source === undefined) return obj.books;
    return obj.books.map((b: RawBook) =>
      b && typeof b === "object" && b.source === undefined
        ? { ...b, source: obj.source }
        : b,
    );
  }
  if (obj.date && obj.title) return [obj as RawBook];
  return [];
};

const parseJsonSafe = (text: string) => {
  try {
    return JSON.parse(text);
  } catch {
    return undefined;
  }
};

/**
 * 從訊息內容（```json 區塊或整段 JSON）和 .json 附件取出所有 JSON。
 */
const extractPayloads = async (
  message: Message,
  { timeoutMs = 15000 }: { timeoutMs?: number } = {},
) => {
  const payloads: unknown[] = [];
  const content = message.content || "";

  const blocks = [...content.matchAll(/```(?:json)?\s*([\s\S]*?)```/gi)].map(
    (m) => m[1],
  );
  if (blocks.length === 0 && /^\s*[[{]/.test(content)) blocks.push(content);
  for (const b of blocks) {
    const parsed = parseJsonSafe(b.trim());
    if (parsed !== undefined) payloads.push(parsed);
  }

  for (const att of message.attachments?.values?.() || []) {
    if (!/\.json$/i.test(att.name || "") || att.size > MAX_ATTACHMENT_BYTES)
      continue;
    const res = await axios.get(att.url, {
      timeout: timeoutMs,
      responseType: "text",
    });
    const parsed = parseJsonSafe(res.data);
    if (parsed !== undefined) payloads.push(parsed);
  }
  return payloads;
};

/**
 * 解析一則訊息裡的書，依來源和期別（週四～下週三）分組。
 * unknownSource 是 source 寫了但不認得的本數（不會存）。
 */
export const parseInboxMessage = async (
  message: Message,
  { timezone, timeoutMs }: { timezone: string; timeoutMs?: number },
) => {
  const payloads = await extractPayloads(message, { timeoutMs });
  const raw = payloads.flatMap(booksFromPayload);

  let unknownSource = 0;
  const groups = new Map<
    string,
    { source: SourceDef; cycle: ReturnType<typeof cycleOf>; books: Kobo99Book[] }
  >();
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
    groups.get(key)!.books.push(book);
  }
  return {
    found: payloads.length,
    rawCount: raw.length,
    unknownSource,
    groups: [...groups.values()],
  };
};
