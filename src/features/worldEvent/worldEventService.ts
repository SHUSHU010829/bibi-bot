import crypto from "crypto";
import { DateTime } from "luxon";
import { worldEvents } from "../../config";
import * as worldEventBuffs from "./worldEventBuffs";
import * as serverFlags from "../serverFlags";
import * as gameTitleService from "../gameTitles/gameTitleService";
import { gameTitles, guildWarehouse, serverId } from "../../config";
import grantActivityXp from "../leveling/grantActivityXp";
import { withUserLock } from "../../utils/userLock";
import type { Client } from "discord.js";
import type { Filter } from "mongodb";
import type {
  WorldEventContribution,
  WorldEventDoc,
  WorldEventKind,
  WorldEventRewards,
  WorldEventState,
} from "../../types/db";
import { isTownLive } from "../town/access";
import { errMessage } from "../../utils/errorInfo";
import { isModuleEnabled } from "../../features/guildSettings/service";
import logger = require("../../utils/logger");

/** world_events.json 的一筆活動設定。 */
export interface WorldEventDefConfig {
  id: string;
  kind?: WorldEventKind;
  label?: string;
  emoji?: string;
  color?: number;
  description?: string;
  /** 開鎮後效果不同時改用這段 */
  townDescription?: string;
  /** 物資 id → 目標量 */
  requirements?: Record<string, number>;
  /** 物資 id → 每人每日上限 */
  dailyLimits?: Record<string, number>;
  collectWindowHoursOverride?: number;
  buffDurationHoursOverride?: number;
  rewards?: WorldEventRewards;
  /** 達標後要寫進 serverFlags 的永久解鎖旗標 */
  unlocks?: string[];
  entryRequirement?: string;
  completion?: { title?: string; lines?: string[]; footer?: string };
  trigger?: {
    kind: string;
    ore?: string;
    fish?: string;
    crop?: string;
    chancePct?: number;
  };
}

/** rollTrigger 的觸發參數，依 kind 給其中一個。 */
export interface TriggerParams {
  ore?: string;
  fish?: string;
  crop?: string;
  /** dungeon_clear 專用；目前沒有事件以主題 / 樓層當條件，但呼叫端有帶。 */
  theme?: string;
  floor?: number;
}

/** contributionScores 的一筆：byItem 是各物資的原始量，pct 是加權後的貢獻百分比。 */
export interface ContributionScore {
  _id: string;
  byItem: Record<string, number>;
  pct: number;
}

export const isEnabled = () => worldEvents?.enabled !== false;
const cfg = () => worldEvents || {};
// config JSON 推論出來是逐條的 literal union，整張表在這裡 cast 一次。
const eventDefs = (): WorldEventDefConfig[] =>
  (cfg().events || []) as unknown as WorldEventDefConfig[];
export const eventDef = (id: string): WorldEventDefConfig | null =>
  eventDefs().find((e) => e.id === id) || null;
export const descriptionOf = (event: { event_id: string; description?: string | null }): string =>
  (isTownLive() && eventDef(event.event_id)?.townDescription) || event.description || "";
export const allEventIds = () => eventDefs().map((e) => e.id);

export const collectWindowMs = () => (cfg().donation?.collectWindowHours || 24) * 3600 * 1000;
export const defaultBuffMs = () => (cfg().donation?.buffDurationHours || 24) * 3600 * 1000;
export const cooldownMs = () => (cfg().donation?.cooldownHours || 168) * 3600 * 1000;
export const globalCooldownMs = () => (cfg().donation?.globalCooldownHours || 72) * 3600 * 1000;
const concurrent = () => cfg().concurrent || 1;

const newEventDbId = () => `we_${crypto.randomBytes(4).toString("hex")}`;

export const isMainline = (def: WorldEventDefConfig | null | undefined) => def?.kind === "mainline";

const kindOf = (eventId: string): WorldEventKind => eventDef(eventId)?.kind || "buff";

// 逼幣在 requirements 裡的 item id。它不是倉庫物品，扣的是錢包。
export const CURRENCY_ITEM = "coins";

// 今天（台北日界）某人對某事件已投入的量。沿用貢獻明細 aggregate，
// 不另存每日計數欄位——活動結束後明細還要拿來發稱號，本來就得保留。
export async function donatedTodayBy(
  client: Client,
  {
    eventDbId,
    userId,
    itemId,
  }: { eventDbId: string; userId: string; itemId: string },
) {
  if (!client?.worldEventContributionsCollection) return 0;
  const startOfToday = DateTime.now().setZone("Asia/Taipei").startOf("day").toJSDate();
  const [agg] = await client.worldEventContributionsCollection
    .aggregate([
      {
        $match: {
          event_db_id: eventDbId,
          user_id: userId,
          item_id: itemId,
          created_at: { $gte: startOfToday },
        },
      },
      { $group: { _id: null, total: { $sum: "$qty" } } },
    ])
    .toArray()
    .catch(() => []);
  return agg?.total || 0;
}

// 逼幣捐獻：條件式原子扣款，餘額不足就整筆不動（捐獻按鈕可連點，不能讓餘額變負）。
// 欄位比照 grantCoins 的寫法（totalCoins / lifetimeSpent / coinsFrom_<source>）。
async function donateCoins(
  client: Client,
  {
    userId,
    guildId,
    event,
    eventDbId,
    amount,
  }: {
    userId: string;
    guildId: string;
    event: WorldEventDoc;
    eventDbId: string;
    amount: number;
  },
) {
  if (!client?.userCoinsCollection) return { ok: false as const, reason: "disabled" as const };
  const SOURCE = "world_event_donate";

  const dec = await client.userCoinsCollection.updateOne(
    { userId, guildId, totalCoins: { $gte: amount } },
    {
      $inc: {
        totalCoins: -amount,
        lifetimeSpent: amount,
        [`coinsFrom_${SOURCE}`]: -amount,
      },
      $set: { updatedAt: new Date() },
    }
  );
  if (dec.modifiedCount === 0) {
    const doc = await client.userCoinsCollection.findOne({ userId, guildId }).catch(() => null);
    return { ok: false as const, reason: "insufficient_coins" as const, have: doc?.totalCoins || 0, need: amount };
  }

  client.coinTransactionsCollection
    ?.insertOne({
      userId,
      guildId,
      amount: -amount,
      source: SOURCE,
      meta: { event_db_id: eventDbId, event_id: event.event_id },
      date: DateTime.now().setZone("Asia/Taipei").toISODate() || "",
      createdAt: new Date(),
    })
    .catch(() => {});

  return applyProgress(client, {
    eventDbId,
    itemId: CURRENCY_ITEM,
    actualQty: amount,
    userId,
    guildId,
    fromCoins: amount,
    rollback: async () => {
      await client.userCoinsCollection.updateOne(
        { userId, guildId },
        {
          $inc: {
            totalCoins: amount,
            lifetimeSpent: -amount,
            [`coinsFrom_${SOURCE}`]: amount,
          },
        }
      ).catch(() => {});
    },
  });
}

// 取「目前活躍」事件（state collecting / buffing）
export async function getActiveEvents(client: Client) {
  if (!client?.worldEventsCollection) return [];
  return await client.worldEventsCollection
    .find({ state: { $in: ["collecting", "buffing"] } })
    .sort({ started_at: -1 })
    .toArray()
    .catch(() => []);
}

export async function getCollectingEvent(client: Client) {
  if (!client?.worldEventsCollection) return null;
  return await client.worldEventsCollection
    .findOne({ state: "collecting" })
    .catch(() => null);
}

// 同類事件冷卻：上一筆 ended 的 ended_at + cooldown
export async function isOnCooldown(client: Client, eventId: string) {
  if (!client?.worldEventsCollection) return false;
  const last = await client.worldEventsCollection
    .find({ event_id: eventId, state: "ended" })
    .sort({ ended_at: -1 })
    .limit(1)
    .toArray()
    .catch(() => []);
  if (!last[0]) return false;
  const since = new Date(last[0].ended_at as Date).getTime();
  return Date.now() - since < cooldownMs();
}

// 全域冷卻：任何事件觸發後 globalCooldown 內，所有事件都不能再開。
// 主線活動與每週花圃不計入——否則開一次主線就把後續一般事件鎖 72 小時。
export async function isOnGlobalCooldown(client: Client) {
  if (!client?.worldEventsCollection) return false;
  const last = await client.worldEventsCollection
    .find({ kind: { $nin: ["mainline", "garden"] } })
    .sort({ started_at: -1 })
    .limit(1)
    .toArray()
    .catch(() => []);
  if (!last[0]?.started_at) return false;
  const since = new Date(last[0].started_at).getTime();
  return Date.now() - since < globalCooldownMs();
}

// 嘗試開啟事件：(1) 並發上限 (2) 冷卻中 (3) trigger 條件
// 回傳 { opened: bool, event? } — opened=false 時不報錯，呼叫端決定要不要通知。
//
// 主線活動（kind: "mainline"）走另一條規則：它會跑好幾天甚至幾週，若也吃
// concurrent / 冷卻，整段期間所有一般世界事件都會被鎖死；反過來它自己也不該
// 被一般事件的並發數擋住。所以兩邊在計數時互相排除。
export async function tryOpenEvent(
  client: Client,
  eventId: string,
  /** 固定時段的活動：編號固定，靠唯一索引擋重複開 */
  slot?: { eventDbId: string; endsAt: Date },
) {
  if (!isEnabled()) return { opened: false as const, reason: "disabled" as const };
  if (!client?.worldEventsCollection) return { opened: false as const, reason: "disabled" as const };

  const def = eventDef(eventId);
  if (!def) return { opened: false as const, reason: "unknown_event" as const };
  const kind = kindOf(eventId);

  const active = await getActiveEvents(client);
  const collecting = active.filter(
    (e) => e.state === "collecting" && kindOf(e.event_id) === kind,
  ).length;
  const limit = kind === "buff" ? concurrent() : 1;
  if (collecting >= limit) return { opened: false as const, reason: "concurrent_full" as const };

  if (kind === "buff") {
    if (await isOnGlobalCooldown(client)) return { opened: false as const, reason: "global_cooldown" as const };
    if (await isOnCooldown(client, eventId)) return { opened: false as const, reason: "cooldown" as const };
  }

  const now = new Date();
  const windowMs = kind === "buff"
    ? collectWindowMs()
    : (def.collectWindowHoursOverride || 336) * 3600 * 1000;
  const endsAt = slot?.endsAt ?? new Date(now.getTime() + windowMs);

  const doc: WorldEventDoc = {
    event_db_id: slot?.eventDbId ?? newEventDbId(),
    event_id: eventId,
    kind: def.kind || "buff",
    state: "collecting" as const,
    started_at: now,
    ends_at: endsAt,
    requirements_remaining: { ...(def.requirements || {}) },
    requirements_total: { ...(def.requirements || {}) },
    daily_limits: { ...(def.dailyLimits || {}) },
    total_contributions: {},
    rewards: def.rewards || {},
    label: def.label,
    emoji: def.emoji,
    description: def.description,
    color: def.color,
  };

  try {
    await client.worldEventsCollection.insertOne(doc);
  } catch (e) {
    return { opened: false as const, reason: "insert_failed" as const, err: errMessage(e) };
  }

  return { opened: true as const, event: doc };
}

// 觸發掛勾：在挖礦掉落、釣魚成功、收成、地下城通關後被呼叫。
// kind: "mining_drop" | "fish_catch" | "farm_harvest" | "dungeon_clear"
// params 視 kind 不同：{ ore } / { fish } / { crop }
export async function rollTrigger(
  client: Client,
  guildId: string,
  kind: string,
  params: TriggerParams = {},
) {
  if (!isEnabled()) return;
  // 世界事件的進度與冷卻是全域的，其他伺服器的行為不能替主伺服器開事件
  if (!isModuleEnabled(guildId, "homeServer")) return;
  if (!client?.worldEventsCollection) return;

  for (const def of eventDefs()) {
    const t = def.trigger;
    if (!t || t.kind !== kind) continue;
    if (t.ore && t.ore !== params.ore) continue;
    if (t.fish && t.fish !== params.fish) continue;
    if (t.crop && t.crop !== params.crop) continue;
    const chance = (t.chancePct || 0) / 100;
    if (chance <= 0) continue;
    if (Math.random() >= chance) continue;
    // 命中：嘗試開啟。並發 / 冷卻擋掉就靜默跳過。
    const r = await tryOpenEvent(client, def.id).catch(() => null);
    if (r?.opened) return r.event;
  }
  return null;
}

/** 每週固定時段開花圃；中途重啟會補開，但剩太短就等下週 */
export async function openGardenIfDue(client: Client, now = DateTime.now()) {
  const g = cfg().garden;
  if (!isEnabled() || !g || !isTownLive()) return null;
  const local = now.setZone("Asia/Taipei");
  const startAt = (weeksAgo: number) =>
    local.startOf("week").plus({ days: g.weekday - 1, hours: g.hour }).minus({ weeks: weeksAgo });
  const start = startAt(0) <= local ? startAt(0) : startAt(1);
  if (local.diff(start, "hours").hours >= g.openGraceHours) return null;

  const eventDbId = `garden_${start.toFormat("yyyyLLdd")}`;
  if (await client.worldEventsCollection.findOne({ event_db_id: eventDbId })) return null;
  const hours = eventDef(g.eventId)?.collectWindowHoursOverride || 48;
  const r = await tryOpenEvent(client, g.eventId, { eventDbId, endsAt: start.plus({ hours }).toJSDate() });
  return r.opened ? r.event : null;
}

// 整體進度取各項需求完成率的平均：主線同時要鐵礦與逼幣，只看其中一項會誤導。
export function overallProgressPct(event: WorldEventDoc): number {
  const totals = Object.entries(event.requirements_total || {});
  if (!totals.length) return 0;
  const sum = totals.reduce((acc, [k, total]) => {
    if (!total) return acc + 1;
    const remain = (event.requirements_remaining || {})[k] || 0;
    return acc + Math.max(0, Math.min(1, (total - remain) / total));
  }, 0);
  return Math.floor((sum / totals.length) * 100);
}

/** 花圃經驗的倍率：種滿全拿，沒種滿但過門檻拿一部分 */
export function gardenXpShare(event: WorldEventDoc): number {
  if (event.state === "completed") return 1;
  return overallProgressPct(event) >= cfg().garden.consolationPct ? cfg().garden.consolationXpShare : 0;
}

/** 已經結束、還沒發完獎的花圃 */
export const gardensToReward = (client: Client) =>
  client.worldEventsCollection
    .find({ kind: "garden", state: { $in: ["completed", "ended"] as WorldEventState[] }, rewarded_at: { $exists: false } })
    .toArray();

export interface FillResult {
  itemId: string;
  deposited: number;
  /** 今天的額度還剩多少沒捐（背包不夠） */
  short: number;
}

/** 一次捐滿今天的上限。只動個人背包，公會倉庫的東西不會被順手捐掉。 */
export const fillDaily = (client: Client, args: Parameters<typeof fillDailyNow>[1]) =>
  withUserLock(`garden_fill:${args.userId}`, () => fillDailyNow(client, args));

async function fillDailyNow(
  client: Client,
  { userId, guildId, eventDbId }: { userId: string; guildId: string; eventDbId: string },
) {
  const event = await client.worldEventsCollection.findOne({ event_db_id: eventDbId, kind: "garden" });
  if (!event || event.state !== "collecting" || event.ends_at.getTime() < Date.now()) return null;
  const results: FillResult[] = [];
  let completed = false;
  for (const [itemId, limit] of Object.entries(event.daily_limits)) {
    const used = await donatedTodayBy(client, { eventDbId, userId, itemId });
    const room = Math.min(limit - used, event.requirements_remaining[itemId] || 0);
    if (room <= 0) continue;
    const have = await personalQty(client, userId, guildId, itemId);
    const qty = Math.min(room, have);
    const r = qty > 0 ? await donate(client, { userId, guildId, eventDbId, itemId, qty, from: "personal" }) : null;
    const deposited = r?.ok ? r.deposited : 0;
    if (r?.ok && r.completed) completed = true;
    results.push({ itemId, deposited, short: room - deposited });
  }
  const fresh = (await client.worldEventsCollection.findOne({ event_db_id: eventDbId })) || event;
  return { event: fresh, results, completed };
}

function bagFieldOf(itemId: string): "fish_bag" | "veggie_bag" | "backpack" {
  const items = guildWarehouse.items as Record<string, { kind?: string } | undefined>;
  const kind = items[itemId]?.kind;
  return kind === "fish_bag" || kind === "veggie_bag" ? kind : "backpack";
}

async function personalQty(client: Client, userId: string, guildId: string, itemId: string): Promise<number> {
  const profile = await client.miningProfilesCollection.findOne({ userId, guildId });
  return (profile?.[bagFieldOf(itemId)] as Record<string, number> | undefined)?.[itemId] || 0;
}

/** 花圃結束後發經驗與稱號。每個人先記名再發，中斷後重跑不會重複。 */
export async function rewardGarden(client: Client, event: WorldEventDoc) {
  const { xpTiers = [], titles = [] } = event.rewards;
  const share = gardenXpShare(event);
  let rewarded = 0;
  for (const { _id: userId, pct } of await contributionScores(client, event)) {
    const xp = Math.floor(share * Math.max(0, ...xpTiers.filter((t) => pct >= t.minPct).map((t) => t.xp)));
    if (!xp) continue;
    const claimed = await client.worldEventsCollection.updateOne(
      { event_db_id: event.event_db_id, rewarded: { $ne: userId } },
      { $push: { rewarded: userId } },
    );
    if (!claimed.modifiedCount) continue;
    rewarded += 1;
    await grantActivityXp(client, "farm", { userId, guildId: serverId, amount: xp, meta: { event: event.event_db_id } });
    if (event.state !== "completed") continue;
    const times = await client.worldEventsCollection.countDocuments({ event_id: event.event_id, state: "completed", rewarded: userId });
    for (const t of titles) {
      if (times < t.times) continue;
      await gameTitleService
        .grant(client, { userId, guildId: serverId, titleId: t.id, source: "town_garden" })
        .catch((e) => logger.warn(`[WORLD_EVENT] 花圃稱號 ${t.id} 給 ${userId}：${errMessage(e)}`));
    }
  }
  await client.worldEventsCollection.updateOne(
    { event_db_id: event.event_db_id },
    { $set: { rewarded_at: new Date() } },
  );
  return rewarded;
}

// 捐獻：自動扣 (個人 mining profile / 公會倉庫) 並更新進度。
// 規則：
//   - rare ores（iron / gold / coal）優先扣個人背包，不足則扣公會倉庫
//   - 魚、菜先扣個人對應袋子，不足扣公會倉庫
//   - 玩家可指定 from = "personal" | "guild" 強制來源
// 同一個人的捐獻排隊處理：每日上限是先查再寫，連點會超過。
export const donate = (client: Client, args: Parameters<typeof donateNow>[1]) =>
  withUserLock(`world_event:${args.userId}`, () => donateNow(client, args));

async function donateNow(
  client: Client,
  {
    userId,
    guildId,
    eventDbId,
    itemId,
    qty,
    from,
  }: {
    userId: string;
    guildId: string;
    eventDbId: string;
    itemId: string;
    qty: number;
    from?: "personal" | "guild" | null;
  },
) {
  if (!isEnabled()) return { ok: false as const, reason: "disabled" as const };
  if (!Number.isInteger(qty) || qty <= 0) return { ok: false as const, reason: "invalid_qty" as const };

  const event = await client.worldEventsCollection
    .findOne({ event_db_id: eventDbId })
    .catch(() => null);
  if (!event) return { ok: false as const, reason: "event_not_found" as const };
  if (event.state !== "collecting") return { ok: false as const, reason: "event_not_collecting" as const };
  if (event.ends_at && new Date(event.ends_at).getTime() < Date.now()) {
    return { ok: false as const, reason: "event_expired" as const };
  }

  // 主線活動的參與門檻：得先打造拓荒錘（防洗頻，也讓「準備階段」本身是個小目標）
  if (event.kind === "mainline") {
    const p = await client.miningProfilesCollection
      .findOne({ userId, guildId }, { projection: { pioneer_hammer: 1 } })
      .catch(() => null);
    if (!p?.pioneer_hammer) return { ok: false as const, reason: "no_pioneer_hammer" as const };
  }

  const remaining = (event.requirements_remaining || {})[itemId] || 0;
  if (remaining <= 0) return { ok: false as const, reason: "no_more_needed" as const, item_id: itemId };
  let actualQty = Math.min(qty, remaining);

  // 每日投入上限（主線活動用）：擋住少數大戶一天清空進度條。
  // 直接對既有的貢獻明細做 aggregate，不必另存欄位。
  const dailyLimit = (event.daily_limits || {})[itemId] || 0;
  if (dailyLimit > 0) {
    const usedToday = await donatedTodayBy(client, { eventDbId, userId, itemId });
    const room = Math.max(0, dailyLimit - usedToday);
    if (room <= 0) {
      return { ok: false as const, reason: "daily_limit" as const, item_id: itemId, limit: dailyLimit, usedToday };
    }
    actualQty = Math.min(actualQty, room);
  }

  // 逼幣：不走背包 / 倉庫，直接從錢包原子扣款
  if (itemId === CURRENCY_ITEM) {
    return donateCoins(client, { userId, guildId, event, eventDbId, amount: actualQty });
  }

  // 決定來源：先看個人背包再公會倉庫
  const bagField = bagFieldOf(itemId);

  const profile = await client.miningProfilesCollection
    .findOne({ userId, guildId })
    .catch(() => null);
  const havePersonal = ((profile as unknown as Record<string, Record<string, number> | undefined>)?.[bagField])?.[itemId] || 0;

  let takeFromPersonal = 0;
  let takeFromGuild = 0;

  if (from === "guild") {
    takeFromGuild = actualQty;
  } else if (from === "personal") {
    takeFromPersonal = actualQty;
  } else {
    takeFromPersonal = Math.min(havePersonal, actualQty);
    takeFromGuild = actualQty - takeFromPersonal;
  }

  // 個人來源：扣 mining profile
  if (takeFromPersonal > 0) {
    const dec = await client.miningProfilesCollection.updateOne(
      {
        userId,
        guildId,
        [`${bagField}.${itemId}`]: { $gte: takeFromPersonal },
      },
      {
        $inc: { [`${bagField}.${itemId}`]: -takeFromPersonal },
        $set: { updatedAt: new Date() },
      }
    );
    if (dec.modifiedCount === 0)
      return { ok: false as const, reason: "insufficient_personal" as const, have: havePersonal, need: takeFromPersonal };
  }

  // 公會來源：扣公會倉庫
  let guildClubId: string | null = null;
  if (takeFromGuild > 0) {
    const m = await client.guildClubMembersCollection
      .findOne({ userId, guildId })
      .catch(() => null);
    if (!m) {
      // 回滾個人
      if (takeFromPersonal > 0) {
        await client.miningProfilesCollection.updateOne(
          { userId, guildId },
          {
            $inc: { [`${bagField}.${itemId}`]: takeFromPersonal },
            $set: { updatedAt: new Date() },
          }
        ).catch(() => {});
      }
      return { ok: false as const, reason: "guild_source_needs_membership" as const };
    }
    guildClubId = m.guild_club_id;
    const dec = await client.guildClubWarehouseCollection.findOneAndUpdate(
      {
        guild_club_id: guildClubId,
        item_id: itemId,
        available_qty: { $gte: takeFromGuild },
      },
      {
        $inc: { qty: -takeFromGuild, available_qty: -takeFromGuild },
        $set: { updated_at: new Date() },
      },
      { returnDocument: "after" }
    );
    if (!dec) {
      // 回滾個人
      if (takeFromPersonal > 0) {
        await client.miningProfilesCollection.updateOne(
          { userId, guildId },
          {
            $inc: { [`${bagField}.${itemId}`]: takeFromPersonal },
            $set: { updatedAt: new Date() },
          }
        ).catch(() => {});
      }
      return { ok: false as const, reason: "insufficient_guild_warehouse" as const, item_id: itemId, need: takeFromGuild };
    }
  }

  return applyProgress(client, {
    eventDbId, itemId, actualQty, userId, guildId,
    fromPersonal: takeFromPersonal,
    fromGuild: takeFromGuild,
    rollback: async () => {
      if (takeFromPersonal > 0) {
        await client.miningProfilesCollection.updateOne(
          { userId, guildId },
          {
            $inc: { [`${bagField}.${itemId}`]: takeFromPersonal },
            $set: { updatedAt: new Date() },
          }
        ).catch(() => {});
      }
      if (takeFromGuild > 0 && guildClubId) {
        await client.guildClubWarehouseCollection.updateOne(
          { guild_club_id: guildClubId, item_id: itemId },
          {
            $inc: { qty: takeFromGuild, available_qty: takeFromGuild },
            $set: { updated_at: new Date() },
          }
        ).catch(() => {});
      }
    },
  });
}

// 推進進度 + 寫貢獻明細 + 達標判定。資源已由呼叫端扣好（背包 / 倉庫 / 錢包），
// 進度更新若輸掉競態就呼叫 rollback() 把資源還回去。
async function applyProgress(
  client: Client,
  {
    eventDbId,
    itemId,
    actualQty,
    userId,
    guildId,
    fromPersonal = 0,
    fromGuild = 0,
    fromCoins = 0,
    rollback,
  }: {
    eventDbId: string;
    itemId: string;
    actualQty: number;
    userId: string;
    guildId: string;
    fromPersonal?: number;
    fromGuild?: number;
    fromCoins?: number;
    rollback?: () => Promise<unknown> | unknown;
  },
) {
  const upd = await client.worldEventsCollection.findOneAndUpdate(
    {
      event_db_id: eventDbId,
      state: "collecting",
      [`requirements_remaining.${itemId}`]: { $gte: actualQty },
    },
    {
      $inc: {
        [`requirements_remaining.${itemId}`]: -actualQty,
        [`total_contributions.${itemId}`]: actualQty,
      },
      $set: { updated_at: new Date() },
    },
    { returnDocument: "after" }
  );
  const updDoc = upd;
  if (!updDoc) {
    await rollback?.();
    return { ok: false as const, reason: "event_progress_race" as const };
  }

  await client.worldEventContributionsCollection.insertOne({
    event_db_id: eventDbId,
    event_id: updDoc.event_id,
    user_id: userId,
    guild_id: guildId,
    item_id: itemId,
    qty: actualQty,
    from_personal: fromPersonal,
    from_guild: fromGuild,
    from_coins: fromCoins,
    created_at: new Date(),
  }).catch(() => {});

  const remainingAll = Object.values(updDoc.requirements_remaining || {});
  const completed = remainingAll.every((v) => (v || 0) <= 0);
  let buffStarted = false;
  let buffEndsAt: Date | null = null;
  if (completed && updDoc.state === "collecting") {
    // 主線活動給的是永久解鎖、花圃給經驗與稱號，都沒有會過期的 buff —— 直接收成 ended，
    // 否則 24 小時後 settleExpired 會發一則「buff 結束」公告，
    // 但深層礦脈根本不會關掉。
    const noBuff = kindOf(updDoc.event_id) !== "buff";
    const buffMs = (eventDef(updDoc.event_id)?.buffDurationHoursOverride || 0) * 3600 * 1000
      || defaultBuffMs();
    const endsAt = new Date(Date.now() + buffMs);
    const transition = await client.worldEventsCollection.findOneAndUpdate(
      { event_db_id: eventDbId, state: "collecting" },
      noBuff
        ? { $set: { state: "completed", completed_at: new Date(), updated_at: new Date() } }
        : { $set: { state: "buffing", buff_started_at: new Date(), ends_at: endsAt, updated_at: new Date() } },
      { returnDocument: "after" }
    );
    if (transition) {
      buffStarted = true;
      buffEndsAt = endsAt;
      await worldEventBuffs.refreshCache(client).catch(() => {});
      // 主線活動達標 → 依貢獻量發稱號（fire-and-forget，不擋捐獻回應）
      if (updDoc.kind === "mainline") {
        awardContributionTitles(client, updDoc, guildId).catch((e) =>
          logger.warn(`[WORLD_EVENT] 發稱號失敗：${e.message}`),
        );
      }
      // 主線活動達標 → 寫入永久解鎖旗標（不是會過期的 buff）
      for (const flag of eventDef(updDoc.event_id)?.unlocks || []) {
        await serverFlags.set(client, guildId, flag).catch(() => {});
      }
    }
  }

  return {
    ok: true as const,
    event: updDoc,
    deposited: actualQty,
    fromPersonal,
    fromGuild,
    fromCoins,
    buffStarted,
    buffEndsAt,
    completed,
  };
}

// 主線活動達標後依貢獻量發稱號。
// 門檻用「佔總目標的百分比」定義，這樣總目標之後被調整（例如依實際庫存重新定案）
// 時，門檻會自動等比縮放，不必回頭改 titles.json。
export async function awardContributionTitles(
  client: Client,
  event: WorldEventDoc,
  guildId: string,
) {
  if (!client?.worldEventContributionsCollection) return { granted: 0 };

  const rows = await contributionScores(client, event);
  if (!rows.length) return { granted: 0 };
  const defs = Object.entries(
    (gameTitles?.defs || {}) as unknown as Record<string, gameTitleService.TitleDef>,
  ).filter(([, d]) => d.req?.contributionPct || d.req?.contributionRank);

  let granted = 0;
  for (const [idx, row] of rows.entries()) {
    const pct = row.pct;
    for (const [titleId, def] of defs) {
      const req = def.req || {};
      const okPct = req.contributionPct && pct >= req.contributionPct;
      const okRank = req.contributionRank && idx < req.contributionRank;
      if (!okPct && !okRank) continue;
      const r = await gameTitleService
        .grant(client, { userId: row._id, guildId, titleId, source: "world_event" })
        .catch(() => null);
      if (r?.newlyAdded) granted++;
    }
  }
  return { granted };
}

// 管理員手動收掉一個事件（主線活動沒有 trigger，開跟關都靠指令）。
// 直接標成 ended，交由 scheduler 的公告流程收尾。
export async function forceEndEvent(client: Client, eventDbId: string) {
  if (!client?.worldEventsCollection) return { ok: false as const, reason: "disabled" as const };
  const now = new Date();
  const upd = await client.worldEventsCollection.findOneAndUpdate(
    {
      event_db_id: eventDbId,
      state: { $in: ["collecting", "buffing"] as WorldEventState[] },
    },
    { $set: { state: "ended", ended_at: now, updated_at: now } },
    { returnDocument: "after" }
  );
  const doc = upd;
  if (!doc) return { ok: false as const, reason: "not_active" as const };
  await worldEventBuffs.refreshCache(client).catch(() => {});
  return { ok: true as const, event: doc };
}

// 主線活動的貢獻排行（發稱號、公告前 N 名用）。
// 貢獻分數：各物資先除以自己的目標再平均，不能把鐵礦與逼幣的原始數量直接相加
// —— 目標差了 400 倍，直接加總會讓逼幣完全主導，專心倒鐵礦的人反而拿不到稱號。
// 主線達標後 state 直接進 completed（不經過會過期的 buffing），
// 所以它不在 getActiveEvents 裡 —— scheduler 得另外撈才發得出達標公告。
// 公告去重靠 WorldEventAnnouncements 的 unique index，所以這裡回傳重複也無妨；
// 時間窗只是避免每分鐘都掃到很久以前的紀錄。
export async function getRecentlyCompleted(
  client: Client,
  { withinDays = 7 }: { withinDays?: number } = {},
) {
  if (!client?.worldEventsCollection) return [];
  const since = new Date(Date.now() - withinDays * 86400000);
  return await client.worldEventsCollection
    .find({ state: "completed", completed_at: { $gte: since } })
    .toArray()
    .catch(() => []);
}

export async function contributionScores(
  client: Client,
  event: WorldEventDoc,
): Promise<ContributionScore[]> {
  if (!client?.worldEventContributionsCollection) return [];
  const goals = event.requirements_total || {};
  const items = Object.keys(goals).filter((k) => goals[k] > 0);
  if (!items.length) return [];

  const rows = await client.worldEventContributionsCollection
    .aggregate([
      { $match: { event_db_id: event.event_db_id } },
      { $group: { _id: { user: "$user_id", item: "$item_id" }, qty: { $sum: "$qty" } } },
    ])
    .toArray()
    .catch(() => []);

  const byUser = new Map<string, Omit<ContributionScore, "pct">>();
  for (const r of rows) {
    const u: Omit<ContributionScore, "pct"> = byUser.get(r._id.user) || { _id: r._id.user, byItem: {} };
    u.byItem[r._id.item] = (u.byItem[r._id.item] || 0) + r.qty;
    byUser.set(r._id.user, u);
  }
  return [...byUser.values()]
    .map((u) => ({
      ...u,
      pct: (items.reduce((s, k) => s + (u.byItem[k] || 0) / goals[k], 0) / items.length) * 100,
    }))
    .sort((a, b) => b.pct - a.pct);
}

export async function contributionRanking(
  client: Client,
  eventDbId: string,
  { itemId, limit = 10 }: { itemId?: string | null; limit?: number } = {},
) {
  if (!client?.worldEventContributionsCollection) return [];
  const match: Filter<WorldEventContribution> = { event_db_id: eventDbId };
  if (itemId) match.item_id = itemId;
  return await client.worldEventContributionsCollection
    .aggregate([
      { $match: match },
      { $group: { _id: "$user_id", total: { $sum: "$qty" } } },
      { $sort: { total: -1 } },
      { $limit: limit },
    ])
    .toArray()
    .catch(() => []);
}

// 用於 scheduler：處理過期。collecting 過 ends_at → ended（失敗）。
//                            buffing 過 ends_at → ended（buff 結束）。
export async function settleExpired(client: Client) {
  if (!client?.worldEventsCollection) return { changed: 0 };
  const now = new Date();
  const list = await client.worldEventsCollection
    .find({
      state: { $in: ["collecting", "buffing"] as WorldEventState[] },
      ends_at: { $lte: now },
    })
    .toArray()
    .catch(() => []);

  let changed = 0;
  const transitions: { event: WorldEventDoc; from: "buffing" | "collecting" }[] = [];
  for (const e of list) {
    const wasBuffing = e.state === "buffing";
    const upd = await client.worldEventsCollection.findOneAndUpdate(
      { event_db_id: e.event_db_id, state: e.state },
      { $set: { state: "ended", ended_at: now, updated_at: now } },
      { returnDocument: "after" }
    );
    if (upd) {
      changed++;
      transitions.push({ event: e, from: wasBuffing ? "buffing" : "collecting" });
    }
  }
  if (changed > 0) await worldEventBuffs.refreshCache(client).catch(() => {});
  return { changed, transitions };
}
