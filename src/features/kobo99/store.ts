import type { Collection } from "mongodb";
import type { DateTime } from "luxon";

import type { Kobo99Book, Kobo99WeekDoc } from "../../types/db";

/** 一期的識別資訊，由 week.ts 的 cycleOf 產生。 */
export interface Cycle {
  id: string;
  year: number;
  week: number;
  start: DateTime;
  end: DateTime;
}

/** mergeBooks 的 url 可省略：沒給就沿用資料庫既有的（收信箱那條路徑沒有來源網址） */
export type MergeBooksInput = Omit<SaveWeekInput, "url"> & { url?: string | null };

export interface SaveWeekInput {
  cycle: Cycle;
  url: string | null;
  books: Kobo99Book[];
  keepDays: number;
}

type Weeks = Collection<Kobo99WeekDoc>;

const countDays = (books?: Kobo99Book[]) => new Set((books || []).map((b) => b.date)).size;

export const getWeek = (collection: Weeks, cycleId: string) =>
  collection.findOne({ _id: cycleId });

export const isComplete = (doc?: Kobo99WeekDoc | null) => countDays(doc?.books) >= 7;

export const saveWeek = async (
  collection: Weeks,
  { cycle, url, books, keepDays }: SaveWeekInput,
) => {
  const now = new Date();
  await collection.updateOne(
    { _id: cycle.id },
    {
      $set: {
        year: cycle.year,
        week: cycle.week,
        startDate: cycle.start.toISODate(),
        endDate: cycle.end.toISODate(),
        url,
        books,
        fetchedAt: now,
        expiresAt: new Date(now.getTime() + keepDays * 24 * 60 * 60 * 1000),
      },
      $setOnInsert: { sent: {} },
    },
    { upsert: true },
  );
};

// 把新收到的書併進這期：同一天同書名的覆蓋，其餘保留（書單可能分好幾則訊息送來）
export const mergeBooks = async (
  collection: Weeks,
  { cycle, url, books, keepDays }: MergeBooksInput,
) => {
  const existing = await getWeek(collection, cycle.id);
  const key = (b: Kobo99Book) => `${b.date}|${b.title}`;
  const merged = new Map((existing?.books || []).map((b) => [key(b), b]));
  for (const b of books) merged.set(key(b), b);
  const all = [...merged.values()].sort((a, b) => a.date.localeCompare(b.date));
  await saveWeek(collection, {
    cycle,
    url: url || existing?.url || null,
    books: all,
    keepDays,
  });
  return { total: all.length, days: countDays(all) };
};

// 先佔位再送，避免兩個排程 / 手動觸發同時跑造成重複推播
export const claimSend = async (
  collection: Weeks,
  cycleId: string,
  date: string,
) => {
  const res = await collection.updateOne(
    { _id: cycleId, [`sent.${date}`]: { $exists: false } },
    { $set: { [`sent.${date}`]: { claimedAt: new Date() } } },
  );
  return res.modifiedCount === 1;
};

export const confirmSend = (collection: Weeks, cycleId: string, date: string) =>
  collection.updateOne(
    { _id: cycleId },
    { $set: { [`sent.${date}.sentAt`]: new Date() } },
  );

export const releaseSend = (collection: Weeks, cycleId: string, date: string) =>
  collection.updateOne({ _id: cycleId }, { $unset: { [`sent.${date}`]: "" } });
