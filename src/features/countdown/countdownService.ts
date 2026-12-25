import { ObjectId } from "mongodb";
import type { MatchKeysAndValues, WithId } from "mongodb";
import { DateTime } from "luxon";

import { countdown as cfg } from "../../config";
import type { Client } from "discord.js";
import type { CountdownDoc } from "../../types/db";

/** mongodb 的 MatchKeysAndValues 是 Readonly，這裡要先累積再 $set。 */
type MutableSet<T> = {
  -readonly [K in keyof MatchKeysAndValues<T>]: MatchKeysAndValues<T>[K];
};

/** 期間提醒的排程參數，planInterval 與 firstSlotAtOrAfter / countSlots 共用。 */
interface IntervalSpec {
  startAt: Date;
  endAt: Date;
  dailyStartMin: number | null | undefined;
  dailyEndMin: number | null | undefined;
  intervalMinutes: number;
}

export const TZ = () => cfg?.timezone || "Asia/Taipei";
const MILESTONES = () => cfg?.milestoneDays || [30, 14, 7, 3, 1];
const INTERVAL = () => cfg?.interval || {};
export const MODE_INTERVAL = "interval";

// 使用者輸入日期解析：接受 yyyy-MM-dd / yyyy/MM/dd，時間 HH:mm（選填）。
// 只寫月日（MM-dd）時自動補當年，若已過則補明年。
export function parseTarget(dateStr: string, timeStr?: string) {
  const tz = TZ();
  const raw = (dateStr || "").trim().replace(/\//g, "-");
  const time = (timeStr || "").trim();

  let dt: DateTime | null = null;
  const full = /^(\d{4})-(\d{1,2})-(\d{1,2})$/.exec(raw);
  const md = /^(\d{1,2})-(\d{1,2})$/.exec(raw);
  if (full) {
    dt = DateTime.fromObject(
      { year: +full[1], month: +full[2], day: +full[3] },
      { zone: tz },
    );
  } else if (md) {
    const now = DateTime.now().setZone(tz);
    dt = DateTime.fromObject(
      { year: now.year, month: +md[1], day: +md[2] },
      { zone: tz },
    );
    if (dt.isValid && dt.startOf("day") < now.startOf("day")) {
      dt = dt.plus({ years: 1 });
    }
  }
  if (!dt || !dt.isValid) return null;

  if (time) {
    const t = /^(\d{1,2}):(\d{2})$/.exec(time);
    if (!t) return null;
    dt = dt.set({ hour: +t[1], minute: +t[2], second: 0, millisecond: 0 });
  } else {
    dt = dt.startOf("day");
  }
  if (!dt.isValid) return null;
  return dt;
}

// 以「日曆天」計算剩餘天數（不看時分），符合里程碑語意。
export function daysUntil(targetAt: Date, now = new Date()) {
  const tz = TZ();
  const target = DateTime.fromJSDate(targetAt, { zone: tz }).startOf("day");
  const today = DateTime.fromJSDate(now, { zone: tz }).startOf("day");
  return Math.round(target.diff(today, "days").days);
}

/** 超過可預約的最遠日期 */
export function isTooFar(at: Date, now = new Date()) {
  return daysUntil(at, now) > cfg.maxDaysAhead;
}

// 建立時預先標記「已經錯過」的里程碑，避免補報過去的天數。
function initialAnnounced(daysLeft: number) {
  return MILESTONES().filter((d) => d > daysLeft);
}

export async function createCountdown(
  client: Client,
  {
    guildId,
    channelId,
    createdBy,
    byPlayer,
    title,
    description,
    targetAt,
  }: {
    guildId: string;
    channelId: string;
    createdBy: string;
    byPlayer: boolean;
    title: string;
    description?: string | null;
    targetAt: Date;
  },
) {
  const daysLeft = daysUntil(targetAt);
  const doc: CountdownDoc = {
    guildId,
    channelId,
    createdBy,
    byPlayer,
    title,
    description: description || "",
    targetAt,
    announced: initialAnnounced(daysLeft),
    finished: false,
    createdAt: new Date(),
  };
  const { insertedId } = await client.countdownsCollection.insertOne(doc);
  doc._id = insertedId;
  return doc;
}

export function isIntervalMode(doc: CountdownDoc | null | undefined) {
  return doc?.mode === MODE_INTERVAL;
}

export function intervalLabel(minutes: number) {
  const hit = (INTERVAL().choices || []).find((c) => c.minutes === minutes);
  if (hit) return hit.name;
  if (minutes % 1440 === 0) return `每 ${minutes / 1440} 天`;
  if (minutes % 60 === 0) return `每 ${minutes / 60} 小時`;
  return `每 ${minutes} 分鐘`;
}

function parseHm(str?: string | null) {
  const m = /^(\d{1,2}):(\d{2})$/.exec((str || "").trim());
  if (!m || +m[1] > 23 || +m[2] > 59) return null;
  return +m[1] * 60 + +m[2];
}

export function hmLabel(min: number) {
  return `${String(Math.floor(min / 60)).padStart(2, "0")}:${String(min % 60).padStart(2, "0")}`;
}

// 每日時段：dailyStartMin > dailyEndMin 視為跨午夜（例 22:00～02:00）。沒設定則全天。
// 時差只查一次：逐格換算時區很慢，而台北沒有日光節約時間。
function dailyWindow(s: IntervalSpec) {
  const { dailyStartMin: from, dailyEndMin: to } = s;
  if (from == null || to == null) return () => true;
  const offset = DateTime.fromJSDate(new Date(s.startAt), { zone: TZ() }).offset;
  return (ms: number) => {
    const m = (Math.floor(ms / 60_000) + offset) % 1440;
    return from <= to ? m >= from && m <= to : m >= from || m <= to;
  };
}

// 提醒時間點固定對齊 startAt + k × 間隔，且落在每日時段內。
// 回傳 ≥ t 的第一個時間點；期間內已沒有則回 null。
function firstSlotAtOrAfter(s: IntervalSpec, t: Date | number) {
  const step = s.intervalMinutes * 60_000;
  const start = new Date(s.startAt).getTime();
  const end = new Date(s.endAt).getTime();
  const at = new Date(t).getTime();
  const inWindow = dailyWindow(s);
  let ms = at <= start ? start : start + Math.ceil((at - start) / step) * step;
  for (; ms <= end; ms += step) {
    if (inWindow(ms)) return new Date(ms);
  }
  return null;
}

// 期間內、時間 ≤ upTo 的提醒次數。
function countSlots(s: IntervalSpec, upTo: Date | number = s.endAt) {
  const step = s.intervalMinutes * 60_000;
  const start = new Date(s.startAt).getTime();
  const last = Math.min(new Date(upTo).getTime(), new Date(s.endAt).getTime());
  const inWindow = dailyWindow(s);
  let n = 0;
  for (let ms = start; ms <= last; ms += step) {
    if (inWindow(ms)) n += 1;
  }
  return n;
}

// 期間提醒的建立前檢查。回傳 { ok: true, startAt, endAt, dailyStartMin, dailyEndMin, nextAt, total, remaining }
// 或 { ok: false, reason, ... }，由指令層轉成錯誤 Container。
export function planInterval(
  {
    startDate,
    startTime,
    endDate,
    endTime,
    intervalMinutes,
    dailyStart,
    dailyEnd,
  }: {
    startDate: string;
    startTime?: string | null;
    endDate: string;
    endTime?: string | null;
    intervalMinutes: number;
    dailyStart?: string | null;
    dailyEnd?: string | null;
  },
  { now = new Date(), byPlayer = false }: { now?: Date; byPlayer?: boolean } = {},
) {
  const icfg = INTERVAL();
  const minMinutes = byPlayer ? cfg.player.minIntervalMinutes : 0;
  if (intervalMinutes < minMinutes) {
    return { ok: false as const, reason: "too_frequent" as const, minMinutes };
  }
  const start = parseTarget(startDate, startTime || icfg.defaultStartTime || "09:00");
  if (!start) return { ok: false as const, reason: "bad_start" as const };
  const end = parseTarget(endDate, endTime || icfg.defaultEndTime || "22:00");
  if (!end) return { ok: false as const, reason: "bad_end" as const };
  const dailyStartMin = parseHm(dailyStart || icfg.dailyStart || "09:00");
  const dailyEndMin = parseHm(dailyEnd || icfg.dailyEnd || "22:00");
  if (dailyStartMin == null || dailyEndMin == null) return { ok: false as const, reason: "bad_window" as const };

  const startAt = start.toJSDate();
  const endAt = end.toJSDate();
  const base = { startAt, endAt, dailyStartMin, dailyEndMin };
  if (endAt < startAt) return { ok: false as const, reason: "end_before_start" as const, ...base };
  if (endAt <= now) return { ok: false as const, reason: "ended" as const, ...base };

  if (daysUntil(startAt, now) < 0) return { ok: false as const, reason: "start_past" as const, ...base };
  if (isTooFar(endAt, now)) return { ok: false as const, reason: "too_far" as const, ...base };
  const s = { ...base, intervalMinutes };
  const nextAt = firstSlotAtOrAfter(s, now);
  if (!nextAt) return { ok: false as const, reason: "no_slot" as const, ...base };

  const total = countSlots(s);
  const remaining = total - countSlots(s, nextAt.getTime() - 1);
  const max = byPlayer ? cfg.player.maxReminders : icfg.maxReminders || 200;
  if (remaining > max) {
    return { ok: false as const, reason: "too_many" as const, ...base, remaining, max };
  }
  return { ok: true as const, ...base, nextAt, total, remaining };
}

export async function createIntervalReminder(
  client: Client,
  {
    guildId,
    channelId,
    createdBy,
    byPlayer,
    title,
    description,
    startAt,
    endAt,
    dailyStartMin,
    dailyEndMin,
    nextAt,
    intervalMinutes,
  }: {
    guildId: string;
    channelId: string;
    createdBy: string;
    byPlayer: boolean;
    title: string;
    description?: string | null;
    startAt: Date;
    endAt: Date;
    dailyStartMin: number;
    dailyEndMin: number;
    nextAt: Date;
    intervalMinutes: number;
  },
) {
  const doc: CountdownDoc = {
    mode: MODE_INTERVAL,
    guildId,
    channelId,
    createdBy,
    byPlayer,
    title,
    description: description || "",
    // targetAt 沿用為「結束時間」，讓列表排序、autocomplete 剩餘天數與倒數共用。
    targetAt: endAt,
    startAt,
    endAt,
    dailyStartMin,
    dailyEndMin,
    intervalMinutes,
    nextAt,
    sentCount: 0,
    finished: false,
    createdAt: new Date(),
  };
  const { insertedId } = await client.countdownsCollection.insertOne(doc);
  doc._id = insertedId;
  return doc;
}

// 以 nextAt 為條件原子地領取這一輪，避免多個 tick 重疊時重複發送。
// bot 停機後恢復只補發一次，nextAt 直接跳到下一個未來時間點；
// 恢復時若已在每日時段外（例如半夜才上線）則不補發，只推進 nextAt。
export async function claimIntervalReminder(
  client: Client,
  doc: WithId<CountdownDoc>,
  now = new Date(),
) {
  // 只有 listDueIntervalReminders 撈出來的期間提醒會進來，這些欄位必定存在。
  const spec = doc as WithId<CountdownDoc> & IntervalSpec;
  const next = firstSlotAtOrAfter(spec, now.getTime() + 1);
  const isLast = !next;
  const skipped = !dailyWindow(spec)(now.getTime());
  const $set: MutableSet<CountdownDoc> = isLast
    ? { finished: true, finishedAt: now }
    : { nextAt: next };
  if (!skipped) $set.lastSentAt = now;
  const res = await client.countdownsCollection.updateOne(
    { _id: doc._id, finished: false, nextAt: doc.nextAt },
    skipped ? { $set } : { $set, $inc: { sentCount: 1 } },
  );
  if (!res.modifiedCount) return null;
  return {
    skipped,
    isLast,
    nextAt: next,
    index: countSlots(spec, now),
    total: countSlots(spec),
  };
}

export async function listDueIntervalReminders(client: Client, now = new Date()) {
  return client.countdownsCollection
    .find({ mode: MODE_INTERVAL, finished: false, nextAt: { $lte: now } })
    .sort({ nextAt: 1 })
    .toArray();
}

export async function listCountdowns(client: Client, guildId: string) {
  return client.countdownsCollection
    .find({ guildId, finished: false })
    .sort({ targetAt: 1 })
    .toArray();
}

/** 還能不能再建立；管理員只受全伺服器上限 */
export async function quotaError(
  client: Client,
  { guildId, userId, byPlayer }: { guildId: string; userId: string; byPlayer: boolean },
) {
  const docs = await listCountdowns(client, guildId);
  if (docs.length >= cfg.maxPerGuild) {
    return { scope: "guild" as const, count: docs.length, max: cfg.maxPerGuild };
  }
  if (!byPlayer) return null;
  const players = docs.filter((d) => d.byPlayer).length;
  if (players >= cfg.player.maxPerGuild) {
    return { scope: "players" as const, count: players, max: cfg.player.maxPerGuild };
  }
  const own = docs.filter((d) => d.createdBy === userId).length;
  return own >= cfg.player.maxPerUser
    ? { scope: "user" as const, count: own, max: cfg.player.maxPerUser }
    : null;
}

/** 玩家只能刪自己建立的，管理員都能刪 */
export function canDelete(doc: CountdownDoc, userId: string, isAdmin: boolean) {
  return isAdmin || doc.createdBy === userId;
}

export async function deleteCountdown(client: Client, guildId: string, id: string) {
  let oid: ObjectId;
  try {
    oid = new ObjectId(id);
  } catch {
    return null;
  }
  const doc = await client.countdownsCollection.findOne({ _id: oid, guildId });
  if (!doc) return null;
  await client.countdownsCollection.deleteOne({ _id: oid });
  return doc;
}

// 決定某筆倒數這次該不該播報。回傳 null 或 { kind, days }。
//   arrival：到期當天（或已過）播一次後結束。
//   milestone：剩餘天數命中 milestoneDays 且尚未播過。
export function dueAnnouncement(doc: CountdownDoc, now = new Date()) {
  if (isIntervalMode(doc)) return null;
  const daysLeft = daysUntil(doc.targetAt, now);
  if (daysLeft <= 0) return { kind: "arrival" as const, days: 0 };
  if (MILESTONES().includes(daysLeft) && !(doc.announced || []).includes(daysLeft)) {
    return { kind: "milestone" as const, days: daysLeft };
  }
  return null;
}
