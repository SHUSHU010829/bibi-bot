// 歸鎮禮：停玩一陣子的人回來時領。所有禮物都由玩家打開 /鎮 才發，不批次發放。
import type { Client } from "discord.js";
import type { ComebackState, ExpeditionDoc, GearKey, MiningProfile, TownProfileDoc } from "../../../types/db";
import { withUserLock } from "../../../utils/userLock";
import * as gameTitleService from "../../gameTitles/gameTitleService";
import { EQUIP_SLOTS, effectiveMaxes, slotEquipped, type EquipSlot } from "../../mining/equipDurability";
import { getOrCreate } from "../../mining/miningProfile";
import { isTownLive } from "../access";
import * as apService from "../apService";
import { DAY_MS, hasPlayed, playedWithin, playsSince, profileSince } from "../playHistory";
import { grantSupplies } from "../supplies";
import { cfg, deadline, dueGifts, isFinished, returnedAt } from "./comebackRules";

export interface EquipLine {
  slot: EquipSlot;
  id: string;
  durability: number;
  max: number;
}

export interface ComebackStatus {
  state: ComebackState;
  sortieDays: number;
}

export type ClaimResult = { ok: true } | { ok: false; reason: "not_eligible" | "friend_inactive" | "friend_taken" };

const recentlyClaimed = (state: ComebackState | undefined): boolean =>
  !!state && state.claimed_at.getTime() > Date.now() - cfg().cooldownDays * DAY_MS;

/** 可以領的話回傳回來的時間，否則 null */
async function eligibleSince(client: Client, profile: TownProfileDoc): Promise<number | null> {
  if (!cfg().enabled || !isTownLive() || recentlyClaimed(profile.comeback)) return null;
  const { userId, guildId } = profile;
  if (!(await hasPlayed(client, userId, guildId))) return null;
  const span = (cfg().windowDays + cfg().awayDays) * DAY_MS;
  const since = returnedAt(await playsSince(client, userId, guildId, Date.now() - span));
  if (since === null) return null;
  // 最近才開始玩的新人，前面沒有紀錄不是因為停玩
  const startedAt = profile.first_sortie_at?.getTime() ?? (await profileSince(client, userId, guildId));
  return startedAt !== null && startedAt > since - cfg().awayDays * DAY_MS ? null : since;
}

export async function isEligible(client: Client, userId: string, guildId: string): Promise<boolean> {
  return (await eligibleSince(client, await apService.getOrCreateTownProfile(client, userId, guildId))) !== null;
}

export async function equipment(client: Client, userId: string, guildId: string): Promise<EquipLine[]> {
  const profile = await getOrCreate(client, userId, guildId);
  const maxes = await effectiveMaxes(client, { userId, guildId, profile });
  return (Object.keys(EQUIP_SLOTS) as EquipSlot[])
    .filter((slot) => slotEquipped(profile, slot))
    .map((slot) => ({
      slot,
      id: profile[EQUIP_SLOTS[slot].idField] as string,
      durability: (profile[EQUIP_SLOTS[slot].duraField] as number | null) ?? 0,
      max: maxes[slot] as number,
    }));
}

/** 領第一天的禮。friend 有值是敘舊包，沒有是獨行包。 */
export const claim = (client: Client, userId: string, guildId: string, friend?: string): Promise<ClaimResult> =>
  // 整個伺服器排隊：同一位朋友不能被兩個人同時指名
  withUserLock(`comeback:${guildId}`, () => claimLocked(client, userId, guildId, friend));

async function claimLocked(client: Client, userId: string, guildId: string, friend?: string): Promise<ClaimResult> {
  const since = await eligibleSince(client, await apService.getOrCreateTownProfile(client, userId, guildId));
  if (since === null) return { ok: false, reason: "not_eligible" };
  if (friend) {
    if (!(await playedWithin(client, friend, guildId, cfg().friendActiveDays))) return { ok: false, reason: "friend_inactive" };
    const taken = await client.townProfilesCollection.findOne({
      guildId,
      "comeback.friend": friend,
      "comeback.claimed_at": { $gt: new Date(Date.now() - cfg().friendCooldownDays * DAY_MS) },
    });
    if (taken) return { ok: false, reason: "friend_taken" };
  }

  const comeback: ComebackState = {
    started_at: new Date(since),
    claimed_at: new Date(),
    pack: friend ? "friend" : "solo",
    ...(friend ? { friend } : {}),
    paid: [],
  };
  const gear = friend ? {} : Object.fromEntries((cfg().soloGear as GearKey[]).map((key) => [`gear.${key}`, 1]));
  await client.townProfilesCollection.updateOne(
    { userId, guildId },
    { $set: { comeback, updatedAt: new Date() }, ...(friend ? {} : { $inc: gear }) },
  );

  await grantFirstDay(client, userId, guildId, comeback.claimed_at);
  return { ok: true };
}

/** 修裝備、給藥水。記號和禮物寫在同一次更新，領到一半中斷可以由 sync 補發而不會重複。 */
async function grantFirstDay(client: Client, userId: string, guildId: string, claimedAt: Date): Promise<void> {
  const profile = await getOrCreate(client, userId, guildId);
  if (profile.comeback_gift_at?.getTime() === claimedAt.getTime()) return;
  const repaired: Partial<MiningProfile> = {};
  for (const item of await equipment(client, userId, guildId)) {
    if (item.durability < item.max) repaired[EQUIP_SLOTS[item.slot].duraField] = item.max;
  }
  await client.miningProfilesCollection.updateOne(
    { userId, guildId, comeback_gift_at: { $ne: claimedAt } },
    {
      $set: { ...repaired, comeback_gift_at: claimedAt, updatedAt: new Date() },
      $inc: { hp_potion_medium: cfg().potions },
    },
  );
}

/** 看進度，順便把已經達成的出勤日禮物發掉。沒領過或已經過期就回傳 null。 */
export async function sync(
  client: Client,
  userId: string,
  guildId: string,
): Promise<{ status: ComebackStatus | null; gifts: string[] }> {
  const state = (await client.townProfilesCollection.findOne({ userId, guildId }))?.comeback;
  if (!state || isFinished(state)) return { status: null, gifts: [] };
  await grantFirstDay(client, userId, guildId, state.claimed_at);
  const days = await client.sortieTripsCollection.distinct("day", {
    userId,
    guildId,
    created_at: { $gte: state.started_at, $lte: new Date(deadline(state)) },
  });
  const gifts: string[] = [];
  for (const gift of dueGifts(state, days.length)) {
    const supplies = cfg().daySupplies[gift];
    const paid = await client.townProfilesCollection.updateOne(
      { userId, guildId, "comeback.claimed_at": state.claimed_at, "comeback.paid": { $ne: gift } },
      { $push: { "comeback.paid": gift }, $inc: { supply_count: supplies, rev: 1 } },
    );
    if (!paid.modifiedCount) continue;
    state.paid.push(gift);
    if (gift === "day3") {
      await gameTitleService.grant(client, { userId, guildId, titleId: cfg().titleId, source: "comeback" });
    }
    gifts.push(
      gift === "day2"
        ? `🎒 歸鎮禮第二個出勤日：行動力補給 +${supplies}`
        : `🎒 歸鎮禮第三個出勤日：行動力補給 +${supplies}，獲得稱號「${gameTitleService.def(cfg().titleId)!.name}」`,
    );
  }
  const over = isFinished(state) || Date.now() > deadline(state);
  return { status: over ? null : { state, sortieDays: days.length }, gifts };
}

/** 三棒都打完的遠征結算後，敘舊包的兩個人各拿補給。回傳配成對的兩人。 */
export async function rewardReunions(client: Client, doc: ExpeditionDoc, fullLegs: number): Promise<[string, string][]> {
  if (doc.legs.length < fullLegs) return [];
  const { guildId } = doc;
  const members = [...new Set(doc.legs.map((leg) => leg.userId))];
  const waiting = await client.townProfilesCollection
    .find({
      guildId,
      userId: { $in: members },
      "comeback.friend": { $in: members },
      "comeback.paid": { $ne: "friend" },
      "comeback.claimed_at": { $gt: new Date(Date.now() - cfg().windowDays * DAY_MS) },
    })
    .toArray();
  const pairs: [string, string][] = [];
  for (const { userId, comeback } of waiting) {
    const friend = comeback!.friend!;
    const paid = await client.townProfilesCollection.updateOne(
      { userId, guildId, "comeback.claimed_at": comeback!.claimed_at, "comeback.paid": { $ne: "friend" } },
      { $push: { "comeback.paid": "friend" }, $inc: { supply_count: cfg().friendSupplies, rev: 1 } },
    );
    if (!paid.modifiedCount) continue;
    await grantSupplies(client, friend, guildId, cfg().friendSupplies);
    pairs.push([userId, friend]);
  }
  return pairs;
}

/** 公開說一聲、通知公會各只能按一次 */
export async function markTold(
  client: Client,
  userId: string,
  guildId: string,
  flag: "announced" | "guild_told",
): Promise<ComebackState | null> {
  const doc = await client.townProfilesCollection.findOneAndUpdate(
    { userId, guildId, comeback: { $exists: true }, [`comeback.${flag}`]: { $ne: true } },
    { $set: { [`comeback.${flag}`]: true } },
    { returnDocument: "after" },
  );
  return doc?.comeback ?? null;
}

/** 訊息沒發出去，讓按鈕可以再按 */
export const unmarkTold = (client: Client, userId: string, guildId: string, flag: "announced" | "guild_told") =>
  client.townProfilesCollection.updateOne({ userId, guildId }, { $unset: { [`comeback.${flag}`]: "" } });
