// 盜賊系統的玩家狀態：惡名（notoriety）、防身道具、統計。
// 惡名採「compute-on-read 衰退」：只存原始值 + 結算基準日，讀取時才依「幾天沒偷」扣減，
// 符合 CLAUDE.md「存來源不存結果」。寫入前一律先 settle 再套 delta，避免重複衰退。
import { DateTime } from "luxon";
import type { Client } from "discord.js";
import type { WithId } from "mongodb";
import { theft } from "../../config";
import type { TheftProfileDoc } from "../../types/db";

/** 讀出來的 profile：DB 欄位 + 當下換算的惡名（notoriety_effective 不存 DB） */
export type TheftProfile = WithId<TheftProfileDoc> & { notoriety_effective: number };

function tz(): string {
  return theft?.timezone || "Asia/Taipei";
}

export function today(): string {
  // toISODate() 只有在時區設定不合法時才回 null
  return DateTime.now().setZone(tz()).toISODate() as string;
}

function decayPerDay(): number {
  return theft?.notoriety?.decayPerDay ?? 1;
}

// 從結算基準日到今天，沒偷竊就每天扣 decayPerDay。
export function effectiveNotoriety(
  doc: Pick<TheftProfileDoc, "notoriety" | "notoriety_as_of"> | null | undefined,
  ref: string = today()
): number {
  const raw = doc?.notoriety || 0;
  if (raw <= 0) return 0;
  const anchor = doc?.notoriety_as_of || ref;
  const days = Math.floor(DateTime.fromISO(ref).diff(DateTime.fromISO(anchor), "days").days);
  if (days <= 0) return raw;
  return Math.max(0, raw - days * decayPerDay());
}

function defaultDoc(userId: string, guildId: string): TheftProfileDoc {
  const now = new Date();
  return {
    userId,
    guildId,
    notoriety: 0,
    notoriety_as_of: today(),
    lifetime_stolen: 0,
    steal_success: 0,
    steal_fail: 0,
    hunt_success: 0,
    defend_success: 0,
    watchdog_count: 0,
    safebox_expires_at: 0,
    night_cloak_count: 0,
    sting_count: 0,
    free_report: false,
    parole_until: 0,
    surrender_history: [],
    last_steal_date: null,
    createdAt: now,
  };
}

export async function getOrCreate(
  client: Client,
  userId: string,
  guildId: string
): Promise<TheftProfile> {
  const doc = await client.theftProfilesCollection.findOneAndUpdate(
    { userId, guildId },
    { $setOnInsert: defaultDoc(userId, guildId), $set: { updatedAt: new Date() } },
    { upsert: true, returnDocument: "after" }
  );
  // upsert + returnDocument: "after" 必定有文件
  const profile = doc as TheftProfile;
  profile.notoriety_effective = effectiveNotoriety(profile);
  return profile;
}

// 先把衰退結算進 notoriety，再套用 delta（可負），下限 0。回傳結算後的值。
export async function adjustNotoriety(
  client: Client,
  userId: string,
  guildId: string,
  delta: number
): Promise<number> {
  const doc = await getOrCreate(client, userId, guildId);
  const settled = effectiveNotoriety(doc);
  const next = Math.max(0, settled + delta);
  await client.theftProfilesCollection.updateOne(
    { userId, guildId },
    { $set: { notoriety: next, notoriety_as_of: today(), updatedAt: new Date() } }
  );
  return next;
}

export function safeboxActive(
  doc: Pick<TheftProfileDoc, "safebox_expires_at"> | null | undefined
): boolean {
  return (doc?.safebox_expires_at || 0) > Date.now();
}
