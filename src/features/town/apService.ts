// 行動力的讀寫。所有扣款都走 rev 樂觀鎖，連點或兩個指令同時跑不會多扣或多拿。
import { DateTime } from "luxon";
import type { Client } from "discord.js";
import { town } from "../../config";
import { getMemberClub, staminaGuildBonus } from "../mining/dungeonService";
import { resolveAp, type ResolvedAp } from "./actionPoints";
import { entitlementsOf, type Entitlement } from "./entitlements";
import type { TownProfileDoc } from "../../types/db";
import type { MemberLike } from "../../utils/memberRoles";

export interface TownActor {
  userId: string;
  guildId: string;
  member?: MemberLike;
}

export interface ApStatus extends ResolvedAp {
  cap: number;
  bonus: number;
  bonusParts: Entitlement[];
  guildCapBonus: number;
  supplyCount: number;
  supplyUsedToday: number;
  supplyDailyLimit: number;
  rev: number;
}

export const todayKey = (now = Date.now()): string =>
  DateTime.fromMillis(now).setZone(town.timezone).toISODate() as string;

export async function getOrCreateTownProfile(
  client: Client,
  userId: string,
  guildId: string,
): Promise<TownProfileDoc> {
  const now = new Date();
  const doc = await client.townProfilesCollection.findOneAndUpdate(
    { userId, guildId },
    {
      $setOnInsert: {
        userId,
        guildId,
        ap: town.actionPoints.cap,
        ap_updated_at: now.getTime(),
        ap_bonus_date: null,
        ap_bonus_granted: 0,
        rev: 0,
        supply_count: 0,
        supply_used_date: null,
        supply_used_count: 0,
        createdAt: now,
      },
    },
    { upsert: true, returnDocument: "after" },
  );
  return doc as TownProfileDoc;
}

export async function getStatus(client: Client, actor: TownActor): Promise<ApStatus> {
  const { userId, guildId, member } = actor;
  const cfg = town.actionPoints;
  const [doc, club] = await Promise.all([
    getOrCreateTownProfile(client, userId, guildId),
    getMemberClub(client, userId, guildId),
  ]);
  const { total: bonus, parts } = entitlementsOf(member);
  const guildCapBonus = staminaGuildBonus(club) > 0 ? cfg.guildStaminaCapBonus : 0;
  const cap = cfg.cap + bonus + guildCapBonus;
  const now = Date.now();
  const today = todayKey(now);
  return {
    ...resolveAp(doc, { now, today, regenMs: cfg.regenMs, cap, bonus }),
    cap,
    bonus,
    bonusParts: parts,
    guildCapBonus,
    supplyCount: doc.supply_count,
    supplyUsedToday: doc.supply_used_date === today ? doc.supply_used_count : 0,
    supplyDailyLimit: cfg.supply.dailyLimit,
    rev: doc.rev,
  };
}

const apFields = (s: ResolvedAp) => ({
  ap: s.ap,
  ap_updated_at: s.ap_updated_at,
  ap_bonus_date: s.ap_bonus_date,
  ap_bonus_granted: s.ap_bonus_granted,
});

/** 以目前狀態為基礎寫回；中間被別人改過就回 false，呼叫端重讀再試。 */
async function commit(
  client: Client,
  actor: TownActor,
  rev: number,
  set: Partial<TownProfileDoc>,
): Promise<boolean> {
  const res = await client.townProfilesCollection.updateOne(
    { userId: actor.userId, guildId: actor.guildId, rev },
    { $set: { ...set, updatedAt: new Date() }, $inc: { rev: 1 } },
  );
  return res.modifiedCount === 1;
}

export type SpendResult =
  | { ok: true; status: ApStatus }
  | { ok: false; reason: "not_enough"; status: ApStatus }
  | { ok: false; reason: "busy" };

export async function spend(client: Client, actor: TownActor, amount: number): Promise<SpendResult> {
  for (let attempt = 0; attempt < 3; attempt += 1) {
    const status = await getStatus(client, actor);
    if (status.ap < amount) return { ok: false, reason: "not_enough", status };
    const ap = status.ap - amount;
    if (await commit(client, actor, status.rev, { ...apFields(status), ap })) {
      return { ok: true, status: { ...status, ap } };
    }
  }
  return { ok: false, reason: "busy" };
}

/** 扣完行動力後流程失敗時退回。退款可以超過上限，避免白白蒸發。 */
export async function refund(client: Client, actor: TownActor, amount: number): Promise<void> {
  await client.townProfilesCollection.updateOne(
    { userId: actor.userId, guildId: actor.guildId },
    { $inc: { ap: amount, rev: 1 }, $set: { updatedAt: new Date() } },
  );
}

export type SupplyResult =
  | { ok: true; restored: number; status: ApStatus }
  | { ok: false; reason: "none" | "daily_limit" | "nearly_full"; status: ApStatus }
  | { ok: false; reason: "busy" };

export async function useSupply(client: Client, actor: TownActor): Promise<SupplyResult> {
  const { restore } = town.actionPoints.supply;
  for (let attempt = 0; attempt < 3; attempt += 1) {
    const status = await getStatus(client, actor);
    if (status.supplyCount <= 0) return { ok: false, reason: "none", status };
    if (status.supplyUsedToday >= status.supplyDailyLimit) {
      return { ok: false, reason: "daily_limit", status };
    }
    // 補下去會溢出就不讓用，不然補給白白浪費。
    if (status.ap + restore > status.cap) return { ok: false, reason: "nearly_full", status };
    const set = {
      ...apFields(status),
      ap: status.ap + restore,
      supply_count: status.supplyCount - 1,
      supply_used_date: todayKey(),
      supply_used_count: status.supplyUsedToday + 1,
    };
    if (await commit(client, actor, status.rev, set)) {
      return { ok: true, restored: restore, status: await getStatus(client, actor) };
    }
  }
  return { ok: false, reason: "busy" };
}
