// 出勤的流程：出發 → 深入／收工 → 結算。
// 收穫先記在 SortieTrips，結算時先把 trip 原子性地關掉再發放，避免重複入帳。
import type { Client } from "discord.js";
import { ObjectId } from "mongodb";
import { DateTime } from "luxon";
import { fishing, mining, town, work } from "../../../config";
import type { DungeonKey, SortieLocation, SortieOffer, SortieTripDoc } from "../../../types/db";
import type { MemberLike } from "../../../utils/memberRoles";
import { getOrCreate, backpackCapacity, backpackUsed, fishBagCapacity, fishBagUsed } from "../../mining/miningProfile";
import { isBagLimitEnforced } from "../../mining/bagStatus";
import * as encounterService from "../../mining/encounterService";
import * as dungeonService from "../../mining/dungeonService";
import * as floorService from "../../dungeon/floorService";
import * as hpService from "../../dungeon/hpService";
import * as guildClubService from "../../guildClub/guildClubService";
import * as buffResolver from "../../buff/buffResolver";
import { netExtraChance } from "../../fishing/fishingNet";
import { locationUnlockDesc } from "../../fishing/fishService";
import * as eventEngine from "../../event/eventEngine";
import * as workService from "../../work/workService";
import dungeonQuestHooks = require("../../quests/dungeonQuestHooks");
import type { QuestHook } from "../../quests/types";
import grantCoins = require("../../economy/grantCoins");
import applyQuestHooks = require("../../quests/applyQuestHooks");
import grantActivityXp = require("../../leveling/grantActivityXp");
import logger = require("../../../utils/logger");
import * as apService from "../apService";
import { applySellTaper } from "../sellTaper";
import { addCoins, cfg, emptyHaul, keepOnFail, rollPortions, rollRisk, segmentBoost, weeklyZones, yieldMultiplier } from "./rules";
import { capItems } from "../deliver";
import * as jobService from "../jobs/jobService";
import { hasTalent, perks, rareMultOf } from "../jobs/jobRules";
import * as gather from "./gather";
import * as dungeonRun from "./dungeonRun";

export type SortieActor = apService.TownActor & { username?: string };

export interface Problem {
  title: string;
  detail: string;
  hint: string;
}

export type TripResult = { ok: true; trip: SortieTripDoc } | { ok: false; problem: Problem };

export interface Settlement {
  trip: SortieTripDoc;
  overflowCoins: number;
  encounter: encounterService.EncounterResult | null;
  appraisal: { qty: number; ts: number; feePerStone: number } | null;
  hooks: QuestHook[];
}

export const LOCATIONS: Record<SortieLocation, { name: string; emoji: string; desc: string }> = {
  mine: { name: "礦坑", emoji: "⛏️", desc: "礦石" },
  water: { name: "水域", emoji: "🎣", desc: "魚與料理材料" },
  dungeon: { name: "地城", emoji: "⚔️", desc: "稀有素材與寶物" },
  work: { name: "打工", emoji: "💼", desc: "逼幣，沒有風險段" },
};

const EXCLUDED_EFFECTS = ["clear_cd", "gift_cd_ticket", "restore_stamina", "lose_stamina"];
const STALE_CLAIM_MS = 2 * 60 * 1000;

const now = () => Date.now();
const zoneNow = () => DateTime.now().setZone(town.timezone);
export const currentZones = (guildId: string) => weeklyZones(guildId, zoneNow().toFormat("kkkk-'W'WW"));

const fail = (title: string, detail: string, hint: string) => ({ ok: false as const, problem: { title, detail, hint } });

export function openTrip(client: Client, { userId, guildId }: { userId: string; guildId: string }) {
  return client.sortieTripsCollection.findOne({ userId, guildId, open: true });
}

export function getTrip(client: Client, actor: SortieActor, tripId: string) {
  return client.sortieTripsCollection.findOne({ trip_id: tripId, userId: actor.userId, guildId: actor.guildId });
}

const rodKeys = () => Object.keys(fishing.rods);
const pickaxeKeys = () => Object.keys(mining.pickaxes);

async function toolTier(client: Client, actor: SortieActor, location: SortieLocation): Promise<number> {
  if (location !== "mine" && location !== "water") return 0;
  const profile = await getOrCreate(client, actor.userId, actor.guildId);
  return location === "mine"
    ? pickaxeKeys().indexOf(profile.pickaxe)
    : rodKeys().indexOf(profile.fishing_rod || "bamboo");
}

async function buildingLevel(client: Client, actor: SortieActor, location: SortieLocation): Promise<number> {
  if (location !== "mine" && location !== "water") return 0;
  const gc = await buffResolver.getGuildClubBuffs(client, actor.userId, actor.guildId);
  const buildings = guildClubService.buildingsOf(gc.club as Parameters<typeof guildClubService.buildingsOf>[0]);
  return location === "mine" ? buildings.mine : buildings.harbor;
}

function floorLocked(spot: dungeonRun.Floor, state: ReturnType<typeof floorService.floorUnlockState>): Problem {
  // 主題本身沒開時，條件寫在 themeState 裡
  const why = "themeState" in state && state.themeState ? state.themeState : state;
  const need = ("requirement" in why ? why.requirement : {}) as { level?: number; floor?: number; count?: number; prereqClears?: number };
  const have = ("progress" in why ? why.progress : {}) as { level?: number; floor?: number; preFloor?: number; preTheme?: string; cleared?: number };
  const title = `🔒 ${dungeonRun.themeName(spot.theme)} ${spot.floor}F 尚未解鎖`;
  const hint = "從較低的樓層開始打。";
  if ("reason" in why && why.reason === "level") {
    return { title, detail: `解鎖條件：等級 ${need.level}\n目前：Lv.${have.level}`, hint: "升級後再來。" };
  }
  if ("reason" in why && why.reason === "prereq_clears") {
    const theme = dungeonRun.themeName(have.preTheme || spot.theme);
    const floor = have.preFloor ?? have.floor;
    const count = need.count ?? need.prereqClears;
    return { title, detail: `解鎖條件：${theme} ${floor}F 通關 ${count} 次\n目前：${have.cleared} 次`, hint };
  }
  return { title, detail: "這一層目前不開放。", hint };
}

/** 出發前的檢查。回傳 null 代表可以出發。 */
export async function checkStart(
  client: Client,
  actor: SortieActor,
  location: SortieLocation,
  option: string,
): Promise<Problem | null> {
  const { userId, guildId } = actor;
  const profile = await getOrCreate(client, userId, guildId);
  const level = await dungeonService.getPlayerLevel(client, userId, guildId);

  if (location === "mine" || location === "dungeon") {
    const cap = backpackCapacity(profile, mining);
    const used = backpackUsed(profile);
    if (used >= cap) {
      return { title: "背包滿了", detail: `目前 ${used}/${cap} 格。`, hint: "先賣掉一些礦石再出發。" };
    }
  }

  if (location === "water") {
    const loc = (fishing.locations as Record<string, { name: string; unlockLevel?: number; requireDungeonClears?: number }>)[option];
    if (!loc) return { title: "沒有這個釣點", detail: "請從選單重新選。", hint: "打 /鎮 重開。" };
    if (level < (loc.unlockLevel || 0) || (profile.dungeon_count || 0) < (loc.requireDungeonClears || 0)) {
      return {
        title: `${loc.name}尚未解鎖`,
        detail: `解鎖條件：${locationUnlockDesc(option)}\n目前：Lv.${level}・通關 ${profile.dungeon_count || 0} 次`,
        hint: "先去溪流，或升級、打地城解鎖。",
      };
    }
    const cap = fishBagCapacity(profile, fishing);
    const used = fishBagUsed(profile);
    if (isBagLimitEnforced(fishing.bagLimitEnforceAt) && used >= cap) {
      return { title: "魚袋滿了", detail: `目前 ${used}/${cap} 條。`, hint: "先賣魚或拿去料理。" };
    }
  }

  if (location === "dungeon") {
    const spot = dungeonRun.parseFloor(option);
    const state = floorService.floorUnlockState(profile, level, spot.theme, spot.floor);
    if (!state.unlocked) return floorLocked(spot, state);
    const club = await dungeonService.getMemberClub(client, userId, guildId);
    const hpMax = await dungeonService.effectiveHpMax(client, { userId, guildId, profile, club, level });
    if (hpService.resolveHp(profile, hpMax).hp < 1) {
      return { title: "血量歸零", detail: "現在進地城會直接倒下。", hint: "喝藥水，或等血量自然回復。" };
    }
  }

  if (location === "work") {
    if (!work?.enabled) return { title: "打工暫停中", detail: "今天沒有工作可接。", hint: "換一個地點。" };
    const today = apService.todayKey();
    const done = await client.sortieTripsCollection.countDocuments({ userId, guildId, day: today, location: "work" });
    const limit = cfg().work.dailyTrips;
    if (done >= limit) {
      return { title: "今天的班排滿了", detail: `打工一天 ${limit} 趟，今天已經 ${done} 趟。`, hint: "明天再來，或換一個地點。" };
    }
  }
  return null;
}

export async function start(
  client: Client,
  actor: SortieActor,
  location: SortieLocation,
  option: string,
): Promise<TripResult> {
  const { userId, guildId } = actor;
  if (await openTrip(client, actor)) {
    return fail("你有一趟還沒結束", "先把上一趟深入或收工。", "打 /鎮 就能看到它。");
  }
  const problem = await checkStart(client, actor, location, option);
  if (problem) return { ok: false, problem };

  const day = apService.todayKey();
  const tripsBefore = await client.sortieTripsCollection.countDocuments({ userId, guildId, day, location });
  const zones = currentZones(guildId);
  const { mult, notes } = yieldMultiplier({
    tripsBefore,
    tierIndex: await toolTier(client, actor, location),
    buildingLevel: await buildingLevel(client, actor, location),
  });
  const hot = zones.hot === location;
  const danger = zones.danger === location;
  if (hot) notes.push("本週熱區，稀有素材加倍");
  if (danger) notes.push("本週危險區，風險升一級");

  const job = await jobService.getState(client, userId, guildId);
  let yieldMult = mult;
  if (location === "dungeon" && hasTalent(job, "explorer")) {
    yieldMult *= 1 + perks().explorerYield;
    notes.push(`探秘 +${Math.round(perks().explorerYield * 100)}%`);
  }

  if (location === "water") {
    const haste = await gather.waterHasteBonus(client, actor);
    if (haste > 0) {
      yieldMult *= 1 + haste;
      notes.push(`料理與宴會 +${Math.round(haste * 100)}%`);
    }
  }

  const trip: SortieTripDoc = {
    trip_id: new ObjectId().toString(),
    userId,
    guildId,
    open: true,
    location,
    option,
    day,
    segment: 0,
    offer: null,
    haul: emptyHaul(),
    mods: {
      yieldMult,
      hot,
      danger,
      notes,
      rareMult: rareMultOf(job),
      bossEase: hasTalent(job, "hunter") ? perks().hunterEase : 0,
    },
    lastReport: [],
    outcome: null,
    rev: 0,
    claimed_at: now(),
    created_at: new Date(),
    expires_at: new Date(now() + cfg().tripTtlMs),
    settled_at: null,
  };
  try {
    await client.sortieTripsCollection.insertOne({ ...trip });
  } catch (error) {
    if ((error as { code?: number }).code !== 11000) throw error;
    return fail("你有一趟還沒結束", "剛剛同時開了兩趟。", "打 /鎮 就能看到它。");
  }

  const cost = town.actionPoints.tripCost;
  const spent = await apService.spend(client, actor, cost);
  if (!spent.ok) {
    await client.sortieTripsCollection.deleteOne({ trip_id: trip.trip_id });
    return spent.reason === "not_enough"
      ? fail("行動力不夠", `出勤要 ${cost} 點，目前 ${spent.status.ap} 點。`, "每小時回 1 點，或在 /鎮 用行動力補給。")
      : fail("剛剛同時有別的操作", "行動力沒有扣。", "請再按一次。");
  }

  // 工匠「開刃」送的加成，出發成功才用掉一趟
  const sharpened = await client.townProfilesCollection.updateOne(
    { userId, guildId, sharpen_trips: { $gte: 1 } },
    { $inc: { sharpen_trips: -1 } },
  );
  if (sharpened.modifiedCount) {
    trip.mods.yieldMult *= 1 + perks().sharpenYield;
    trip.mods.notes.push(`開刃 +${Math.round(perks().sharpenYield * 100)}%`);
    await client.sortieTripsCollection.updateOne({ trip_id: trip.trip_id }, { $set: { mods: trip.mods } });
  }

  if (location === "water") {
    const net = await client.miningProfilesCollection.updateOne(
      { userId, guildId, fishing_net_uses: { $gte: 1 } },
      { $inc: { fishing_net_uses: -1 } },
    );
    if (net.modifiedCount) {
      trip.mods.net = true;
      trip.mods.notes.push(`撈網 ${Math.round(netExtraChance() * 100)}% 多撈一條`);
      await client.sortieTripsCollection.updateOne({ trip_id: trip.trip_id }, { $set: { mods: trip.mods } });
    }
  }

  try {
    await runSegment(client, actor, trip, { portions: 1, boss: false });
  } catch (error) {
    if (trip.mods.net) {
      await client.miningProfilesCollection.updateOne({ userId, guildId }, { $inc: { fishing_net_uses: 1 } });
    }
    await client.sortieTripsCollection.deleteOne({ trip_id: trip.trip_id });
    await apService.refund(client, actor, cost);
    throw error;
  }
  return { ok: true, trip };
}

/** 跑下一段並把結果寫回 trip（就地更新傳入的物件） */
async function runSegment(
  client: Client,
  actor: SortieActor,
  trip: SortieTripDoc,
  { portions, boss }: { portions: number; boss: boolean },
): Promise<void> {
  const segment = trip.segment + 1;
  const input: gather.GatherInput = {
    actor,
    haul: trip.haul,
    portions,
    rare: segment === 3,
    hot: trip.mods.hot,
    yieldMult: trip.mods.yieldMult,
    rareMult: trip.mods.rareMult,
    bossEase: trip.mods.bossEase,
    net: trip.mods.net,
  };
  let failed = false;

  if (trip.location === "mine") {
    trip.lastReport = await gather.gatherMine(client, input);
  } else if (trip.location === "water") {
    trip.lastReport = await gather.gatherWater(client, trip.option, input);
  } else if (trip.location === "work") {
    trip.lastReport = await gather.gatherWork(client, trip.option, input);
  } else {
    const spot = dungeonRun.parseFloor(trip.option);
    const bossDef = boss ? await dungeonRun.availableBoss(client, actor, spot) : null;
    const result = await dungeonRun.fightSegment(client, spot, segment, input, bossDef);
    trip.lastReport = result.lines;
    failed = !result.won;
  }
  trip.segment = segment;

  if (failed) {
    await wearTool(client, actor, trip.location);
    trip.outcome = "fail";
    trip.offer = null;
  } else if (segment >= 3 || trip.location === "work") {
    trip.outcome = "done";
    trip.offer = null;
  } else {
    trip.offer = await nextOffer(client, actor, trip);
  }
  const written = await client.sortieTripsCollection.updateOne(
    { trip_id: trip.trip_id, open: true, rev: trip.rev },
    {
      $set: {
        haul: trip.haul,
        segment: trip.segment,
        offer: trip.offer,
        outcome: trip.outcome,
        lastReport: trip.lastReport,
      },
    },
  );
  if (!written.matchedCount) logger.error(`sortie ${trip.trip_id}: 第 ${segment} 段寫回失敗，trip 已被結算`);
}

async function nextOffer(client: Client, actor: SortieActor, trip: SortieTripDoc): Promise<SortieOffer> {
  const portions = rollPortions();
  if (trip.location === "dungeon") {
    const spot = dungeonRun.parseFloor(trip.option);
    const next = trip.segment + 1;
    const boost = segmentBoost(spot.floor, next);
    const offer: SortieOffer = { portions, risk: null, winRate: await dungeonRun.winOdds(client, actor, spot, boost) };
    const boss = next === 3 ? await dungeonRun.availableBoss(client, actor, spot) : null;
    if (boss) {
      offer.bossWinRate = await dungeonRun.winOdds(client, actor, spot, boost - (trip.mods.bossEase ?? 0), boss);
    }
    return offer;
  }
  const location = trip.location as "mine" | "water";
  const shift = (trip.mods.danger ? 1 : 0) - (gather.cooldownEventActive(trip.guildId, location) ? 1 : 0);
  return { portions, risk: rollRisk(shift) };
}

async function claim(client: Client, actor: SortieActor, tripId: string): Promise<SortieTripDoc | null> {
  const trip = await getTrip(client, actor, tripId);
  if (!trip?.open || !trip.offer) return null;
  const claimed = await client.sortieTripsCollection.updateOne(
    { trip_id: tripId, open: true, rev: trip.rev, offer: { $ne: null } },
    { $inc: { rev: 1 }, $set: { offer: null, claimed_at: now() } },
  );
  return claimed.modifiedCount ? { ...trip, rev: trip.rev + 1 } : null;
}

const STALE = () => fail("這一步已經處理過了", "可能按了兩次，或這趟已經結束。", "打 /鎮 看目前狀態。");

async function wearTool(client: Client, actor: SortieActor, location: SortieLocation): Promise<void> {
  const { userId, guildId } = actor;
  const wear = cfg().failExtraWear;
  const profile = await getOrCreate(client, userId, guildId);
  const slot =
    location === "mine"
      ? { tool: "pickaxe", base: "wood", durability: "pickaxe_durability", max: "pickaxe_max_durability" }
      : location === "water"
        ? { tool: "fishing_rod", base: "bamboo", durability: "rod_durability", max: "rod_max_durability" }
        : { tool: "weapon", base: "fist", durability: "weapon_durability", max: null };
  const current = profile[slot.tool as "pickaxe" | "fishing_rod" | "weapon"];
  const left = profile[slot.durability as "pickaxe_durability" | "rod_durability" | "weapon_durability"];
  if (!current || current === slot.base || typeof left !== "number") return;
  const filter = { userId, guildId, [slot.tool]: current };
  if (left - wear <= 0) {
    await client.miningProfilesCollection.updateOne(filter, {
      $set: { [slot.tool]: slot.base, [slot.durability]: null, ...(slot.max ? { [slot.max]: null } : {}) },
    });
  } else {
    await client.miningProfilesCollection.updateOne(filter, { $inc: { [slot.durability]: -wear } });
  }
}

export async function deeper(
  client: Client,
  actor: SortieActor,
  tripId: string,
  { boss = false, rng = Math.random }: { boss?: boolean; rng?: () => number } = {},
): Promise<TripResult> {
  const trip = await claim(client, actor, tripId);
  if (!trip?.offer) return STALE();
  const offer = trip.offer;

  const chance = offer.risk === null ? 0 : cfg().risks[offer.risk]?.chance ?? 0;
  if (rng() < chance) {
    await wearTool(client, actor, trip.location);
    trip.segment += 1;
    trip.outcome = "fail";
    trip.lastReport = [`💥 踩空了！只帶回 ${Math.round(cfg().failKeepPct * 100)}%，裝備多磨損 ${cfg().failExtraWear} 點`];
    await client.sortieTripsCollection.updateOne(
      { trip_id: tripId, open: true, rev: trip.rev },
      { $set: { segment: trip.segment, outcome: trip.outcome, lastReport: trip.lastReport } },
    );
    return { ok: true, trip };
  }

  try {
    await runSegment(client, actor, trip, { portions: offer.portions, boss: boss && offer.bossWinRate !== undefined });
  } catch (error) {
    // 還回這一段的選項，玩家可以再按一次或收工
    await client.sortieTripsCollection.updateOne({ trip_id: tripId, open: true, rev: trip.rev }, { $set: { offer } });
    throw error;
  }
  return { ok: true, trip };
}

/** 魔晶鎬／魔晶竿：每天一次重擲第三段份量 */
export async function canReroll(client: Client, actor: SortieActor, trip: SortieTripDoc): Promise<boolean> {
  if (trip.segment !== 2 || !trip.offer || (trip.location !== "mine" && trip.location !== "water")) return false;
  const profile = await getOrCreate(client, actor.userId, actor.guildId);
  const tool = trip.location === "mine" ? profile.pickaxe : profile.fishing_rod;
  if (tool !== "magic") return false;
  const townProfile = await apService.getOrCreateTownProfile(client, actor.userId, actor.guildId);
  return townProfile.reroll_dates?.[trip.location] !== apService.todayKey();
}

export async function reroll(client: Client, actor: SortieActor, tripId: string): Promise<TripResult> {
  const trip = await getTrip(client, actor, tripId);
  if (!trip?.open || !trip.offer || !(await canReroll(client, actor, trip))) return STALE();
  const location = trip.location as "mine" | "water";
  const today = apService.todayKey();
  const used = await client.townProfilesCollection.updateOne(
    { userId: actor.userId, guildId: actor.guildId, [`reroll_dates.${location}`]: { $ne: today } },
    { $set: { [`reroll_dates.${location}`]: today } },
  );
  if (!used.modifiedCount) return STALE();
  const offer = { ...trip.offer, portions: rollPortions() };
  // rev 一併加一，讓同時按下的「深入」改用新的份量重按
  const written = await client.sortieTripsCollection.updateOne(
    { trip_id: tripId, open: true, rev: trip.rev, offer: { $ne: null } },
    { $set: { offer }, $inc: { rev: 1 } },
  );
  if (!written.modifiedCount) {
    await client.townProfilesCollection.updateOne(
      { userId: actor.userId, guildId: actor.guildId },
      { $unset: { [`reroll_dates.${location}`]: "" } },
    );
    return STALE();
  }
  return { ok: true, trip: { ...trip, offer, rev: trip.rev + 1 } };
}

/**
 * 結算並發放。已經結算過回傳 null。
 * outcome 為 fail 時只帶回 failKeepPct。
 */
export async function settle(
  client: Client,
  actor: SortieActor,
  trip: SortieTripDoc,
  outcome: NonNullable<SortieTripDoc["outcome"]>,
): Promise<Settlement | null> {
  const haul = outcome === "fail" ? keepOnFail(trip.haul) : trip.haul;
  const closed = await client.sortieTripsCollection.updateOne(
    { trip_id: trip.trip_id, open: true, rev: trip.rev },
    { $set: { open: false, outcome, offer: null, haul, settled_at: new Date() }, $inc: { rev: 1 } },
  );
  if (!closed.modifiedCount) return null;
  trip = { ...trip, open: false, outcome, offer: null, haul };

  const { userId, guildId, member, username } = actor;
  const profile = await getOrCreate(client, userId, guildId);
  const { inc, overflowByOre, granted } = capItems(profile, haul.items);
  let overflowCoins = 0;
  const stones = granted["backpack.stone"] || 0;
  const diamonds = granted["backpack.diamond"] || 0;

  if (trip.location === "mine") {
    inc.mine_count_total = haul.ores.length;
  } else if (trip.location === "water") {
    inc.fish_count_total = haul.fishes.length;
  }
  const appraisalCfg = mining.stoneAppraisal;
  const ts = now();
  const appraisal =
    appraisalCfg?.enabled && trip.location === "mine" && stones > 0
      ? { qty: stones, ts, feePerStone: appraisalCfg.feePerStone || 0 }
      : null;
  await client.miningProfilesCollection.updateOne(
    { userId, guildId },
    {
      ...(Object.keys(inc).length ? { $inc: inc } : {}),
      $set: {
        ...(trip.location === "mine" ? { pending_appraisal: appraisal ? { qty: stones, ts } : null } : {}),
        updatedAt: new Date(),
      },
    },
  );

  // 背包滿了自動賣掉的部分，和手動賣給系統吃同一套折扣
  for (const [key, gross] of Object.entries(overflowByOre)) {
    overflowCoins += (await applySellTaper(client, userId, guildId, `ore_${key}`, gross)).total;
  }
  addCoins(haul, "mine_overflow", overflowCoins);
  for (const [source, amount] of Object.entries(haul.coins)) {
    if (amount <= 0) continue;
    const grant = await grantCoins(client, {
      userId,
      guildId,
      username,
      member,
      amount,
      source,
      meta: { town: trip.location },
    }).catch((e) => logger.error(`sortie ${trip.trip_id} 發幣 ${source} ${amount}: ${e}`));
    // 實際入帳可能含公會加成，面板照實顯示
    if (grant && grant.granted) haul.coins[source] = grant.granted;
  }

  const loggedAt = new Date();
  if (haul.ores.length) {
    client.mineLogsCollection
      .insertMany(haul.ores.map(([ore, qty]) => ({ user_id: userId, guild_id: guildId, ore, qty, ts: loggedAt })))
      .catch((e) => logger.error(`sortie mine logs: ${e}`));
  }
  if (haul.fishes.length) {
    client.fishLogsCollection
      .insertMany(haul.fishes.map(([fish]) => ({ user_id: userId, guild_id: guildId, fish, location: trip.option, ts: loggedAt })))
      .catch((e) => logger.error(`sortie fish logs: ${e}`));
  }
  if (haul.xp > 0) {
    const activity = trip.location === "water" ? "fish" : trip.location;
    await grantActivityXp(client, activity, { userId, guildId, username, member, amount: haul.xp, meta: { town: true } })
      .catch((e) => logger.error(`sortie xp: ${e}`));
  }

  await jobService.addXp(client, userId, guildId, town.jobs.xp.sortie);
  const encounter = await rollEncounter(client, actor, trip);
  rollWorldEvent(client, trip).catch((e) => logger.error(`sortie world event: ${e}`));

  return { trip, overflowCoins, encounter, appraisal, hooks: questHooks(trip, diamonds) };
}

async function rollEncounter(client: Client, actor: SortieActor, trip: SortieTripDoc) {
  if (trip.outcome === "fail" || (trip.location !== "mine" && trip.location !== "dungeon")) return null;
  const spot = trip.location === "dungeon" ? dungeonRun.parseFloor(trip.option) : null;
  const main = Object.entries(trip.haul.items)
    .filter(([field]) => field.startsWith("backpack."))
    .sort((a, b) => b[1] - a[1])[0];
  return encounterService
    .trigger(client, {
      context: spot ? "dungeon" : "mining",
      userId: actor.userId,
      guildId: actor.guildId,
      member: actor.member,
      username: actor.username,
      baseResult: main ? { ore: main[0].split(".")[1], qty: main[1] } : null,
      themeId: spot ? (spot.theme as DungeonKey) : null,
      battleResult: spot ? "win" : null,
      encounterRatePct: spot ? dungeonRun.floorDef(spot)?.encounterRatePct : undefined,
      excludeEffects: EXCLUDED_EFFECTS,
    })
    .catch((e) => {
      logger.error(`sortie encounter: ${e}`);
      return null;
    });
}

// 逐筆擲、開出一個就停：同時擲會彼此看不到對方剛開的事件，繞過「同時一個」與冷卻。
async function rollWorldEvent(client: Client, trip: SortieTripDoc): Promise<void> {
  const events = require("../../worldEvent/worldEventService") as typeof import("../../worldEvent/worldEventService");
  if (trip.location === "mine") {
    for (const [ore] of trip.haul.ores) if (await events.rollTrigger(client, trip.guildId, "mining_drop", { ore })) return;
  }
  if (trip.location === "water") {
    for (const [fish] of trip.haul.fishes) if (await events.rollTrigger(client, trip.guildId, "fish_catch", { fish })) return;
  }
  for (const battle of trip.haul.battles) {
    if (!battle.won) continue;
    if (await events.rollTrigger(client, trip.guildId, "dungeon_clear", { theme: battle.theme, floor: battle.floor })) return;
  }
}

function questHooks(trip: SortieTripDoc, diamonds: number): QuestHook[] {
  const { haul, location } = trip;
  const hooks: QuestHook[] = [];
  if (location === "mine" && haul.ores.length) {
    const delta = haul.ores.length;
    for (const questId of ["daily_mine_3", "weekly_mine_20", "daily_cd_mine", "weekly_cd_mine"]) {
      hooks.push({ questId, delta });
    }
    const rare = haul.ores.filter(([ore]) => gather.RARE_ORES.includes(ore)).length;
    if (rare) hooks.push({ questId: "daily_rare_ore", delta: rare });
    if (diamonds) hooks.push({ questId: "weekly_diamond", delta: diamonds });
    for (const [ore] of haul.ores) hooks.push(...eventEngine.getEventQuestHooksByType("mine_count", { ore }));
  }
  if (location === "water" && haul.fishes.length) {
    const delta = haul.fishes.length;
    hooks.push({ questId: "daily_cd_fish", delta }, { questId: "weekly_cd_fish", delta });
    for (const [fish] of haul.fishes) {
      hooks.push(...eventEngine.getEventQuestHooksByType("fish_count", { fish }));
      if (eventEngine.resolveFishDef(fish)?.event) {
        hooks.push(...eventEngine.getEventQuestHooksByType("event_fish_count", { fish }));
      }
    }
  }
  if (location === "work") {
    for (let i = 0; i < haul.workShifts; i += 1) hooks.push({ questId: "daily_work" });
  }
  for (const battle of haul.battles) hooks.push(...dungeonQuestHooks(battle));
  return hooks;
}

/** 放著沒按的出勤到期後照收工結算 */
export async function settleExpired(client: Client): Promise<number> {
  const stale = await client.sortieTripsCollection
    .find({ open: true, expires_at: { $lt: new Date() } })
    .limit(50)
    .toArray();
  let settled = 0;
  for (const trip of stale) {
    const actor: SortieActor = { userId: trip.userId, guildId: trip.guildId, member: null as unknown as MemberLike };
    const result = await settle(client, actor, trip, trip.outcome ?? "expired").catch((e) => {
      logger.error(`sortie ${trip.trip_id} 到期結算: ${e}`);
      return null;
    });
    if (!result) continue;
    settled += 1;
    await applyQuestHooks(client, { userId: trip.userId, guildId: trip.guildId }, result.hooks);
  }
  return settled;
}

/** 收工。深入到一半（選項暫時清空）時不給收，避免收穫在寫回前就被結算。 */
export async function stop(client: Client, actor: SortieActor, tripId: string): Promise<Settlement | null> {
  const trip = await getTrip(client, actor, tripId);
  if (!trip?.open) return null;
  if (!trip.offer && now() - trip.claimed_at < STALE_CLAIM_MS) return null;
  return settle(client, actor, trip, trip.outcome ?? "stop");
}

export const workTypes = () => (work.workTypes || []).map((t: { key: string }) => workService.resolveWorkType(t.key));
