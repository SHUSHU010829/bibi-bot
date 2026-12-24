import type { Filter } from "mongodb";
import type { MiningProfile, MiningProfileDoc } from "../../types/db";
import { gameTitles, farming } from "../../config";
import * as eventEngine from "./eventEngine";
import { getOrCreate } from "../mining/miningProfile";
import grantCoins from "../economy/grantCoins";
import * as gameTitleService from "../gameTitles/gameTitleService";
import type { Client } from "discord.js";
import type { EventExchange } from "./eventEngine";
import type { MemberLike } from "../../utils/memberRoles";
import logger = require("../../utils/logger");
import { town } from "../../config";
import { isTownLive } from "../town/access";
import { grantSupplies } from "../town/supplies";

/** 兌換成本的統一視角：限定魚與限定礦石只差在扣哪個袋子、怎麼稱呼 */
export interface ExchangeCost {
  key: string;
  qty: number;
  name: string;
  emoji: string;
  unit: string;
  bag: "fish_bag" | "backpack";
  /** 取得這項成本的指令 */
  source: string;
}

export function costOf(x: Pick<EventExchange, "cost">): ExchangeCost {
  const { cost } = x;
  if ("ore" in cost) {
    const def = eventEngine.resolveOreDef(cost.ore);
    return {
      key: cost.ore,
      qty: cost.qty,
      name: def?.name || "未知礦石",
      emoji: def?.emoji || "⛏️",
      unit: "顆",
      bag: "backpack",
      source: "/挖礦",
    };
  }
  const def = eventEngine.resolveFishDef(cost.fish);
  return {
    key: cost.fish,
    qty: cost.qty,
    name: def?.name || "未知魚種",
    emoji: def?.emoji || "🐟",
    unit: "條",
    bag: "fish_bag",
    source: "/釣魚",
  };
}

function ownedOf(profile: Pick<MiningProfile, "fish_bag" | "backpack">, cost: ExchangeCost): number {
  return ((profile[cost.bag] || {}) as Record<string, number>)[cost.key] || 0;
}

/** 玩家視角的兌換項目（decorate 的回傳） */
export type DecoratedExchange = EventExchange & {
  costItem: ExchangeCost;
  owned: number;
  used: number;
  limit: number;
  soldOut: boolean;
  affordable: boolean;
  maxTimes: number;
};

interface ActorCtx {
  userId: string;
  guildId: string;
  username?: string;
  member?: MemberLike;
}

// 限定兌換所服務：用活動的限定魚 / 限定礦石換獎勵（金幣 / CD 縮短券 / 連續通行證 / 礦石 / 背包道具 / 稱號）。
// 兌換次數記在 miningProfiles.event_exchange_counts.<exchangeId>，扣成本與計次原子完成。

export function titleName(titleId: string): string {
  const def = (gameTitles?.defs as Record<string, { name?: string; emoji?: string } | undefined>)?.[titleId];
  return def ? `${def.emoji || "🏅"} ${def.name}` : titleId;
}

// 背包道具獎勵的中文標籤（單一來源：farming 施肥材料表）。新增可兌換背包道具時補這裡。
export function backpackItemDef(itemKey: string): { name: string; emoji: string } {
  const fert = (farming?.fertilizers as Record<string, { name: string; emoji?: string } | undefined>)?.[itemKey];
  if (fert) return { name: fert.name, emoji: fert.emoji || "🎁" };
  return { name: itemKey, emoji: "🎁" };
}

// 某獎勵在玩家視角的完整狀態（持有量、已兌換、上限、可否兌換）。
function decorate(
  x: EventExchange,
  profile: MiningProfile,
  counts: Record<string, number>,
): DecoratedExchange {
  const costItem = costOf(x);
  const owned = ownedOf(profile, costItem);
  const used = counts[x.id] || 0;
  const limit = x.limitPerUser || 0;
  const soldOut = limit > 0 && used >= limit;
  return {
    ...x,
    costItem,
    owned,
    used,
    limit,
    soldOut,
    affordable: owned >= x.cost.qty && !soldOut,
    maxTimes: maxTimes(x, owned, used),
  };
}

// 目前最多可連續兌換幾次（受持有量與每人上限雙重限制）。
function maxTimes(x: EventExchange, owned: number, used: number): number {
  const byOwned = Math.floor(owned / x.cost.qty);
  const limit = x.limitPerUser || 0;
  return limit > 0 ? Math.max(0, Math.min(byOwned, limit - used)) : byOwned;
}

export async function listExchanges(
  client: Client,
  { userId, guildId }: Pick<ActorCtx, "userId" | "guildId">,
): Promise<{ active: boolean; items: DecoratedExchange[] }> {
  const exchanges = eventEngine.getEventExchanges();
  if (exchanges.length === 0) return { active: false, items: [] };
  const profile = await getOrCreate(client, userId, guildId);
  const counts = profile.event_exchange_counts || {};
  return { active: true, items: exchanges.map((x) => decorate(x, profile, counts)) };
}

// 發放獎勵，回傳 { text, titleAward? }。text 為可讀獎勵文字（供成功橫幅）；
// titleAward 僅在獎勵為稱號時附上 { titleId, newlyAdded }，供上層決定是否公告限定稱號。
// 成本已於外層原子扣除；times 為一次兌換的份數（一鍵換完時 > 1）。
async function grantReward(
  client: Client,
  {
    userId,
    guildId,
    username,
    member,
    exchange,
    times = 1,
  }: ActorCtx & { exchange: EventExchange; times?: number },
): Promise<{ text: string; titleAward?: { titleId: string; newlyAdded: boolean } | null }> {
  const base = exchange.reward || {};
  const rw = { ...base, qty: (base.qty || 0) * times };
  if (rw.type === "coins") {
    const g = await grantCoins(client, {
      userId,
      guildId,
      username,
      member,
      amount: rw.qty,
      source: "event_prize",
      meta: { exchange: exchange.id, event: exchange.eventId, times },
    }).catch(() => null);
    return { text: `🪙 ${(g?.granted ?? rw.qty).toLocaleString()} 幣` };
  }
  if (rw.type === "cdTicket" && isTownLive()) {
    const amount = rw.qty * town.retired.cdTicketRefund;
    await grantCoins(client, {
      userId,
      guildId,
      username,
      amount,
      source: "event_prize",
      meta: { exchange: exchange.id, event: exchange.eventId, times },
    });
    return { text: `🪙 ${amount.toLocaleString()} 幣（冷卻券已停用，改發逼幣）` };
  }
  if (rw.type === "batchPass" && isTownLive()) {
    const qty = rw.qty * town.retired.freePassSupplies;
    await grantSupplies(client, userId, guildId, qty);
    return { text: `🍱 行動力補給 ×${qty}` };
  }
  if (rw.type === "cdTicket") {
    await client.miningProfilesCollection.updateOne(
      { userId, guildId },
      { $inc: { cd_ticket_count: rw.qty }, $set: { updatedAt: new Date() } },
    );
    return { text: `🎫 CD 縮短券 ×${rw.qty}` };
  }
  if (rw.type === "batchPass") {
    await client.miningProfilesCollection.updateOne(
      { userId, guildId },
      { $inc: { batch_pass_count: rw.qty }, $set: { updatedAt: new Date() } },
    );
    return { text: `🎟️ 連續通行證 ×${rw.qty}` };
  }
  if (rw.type === "ore") {
    await client.miningProfilesCollection.updateOne(
      { userId, guildId },
      { $inc: { [`backpack.${rw.oreKey}`]: rw.qty }, $set: { updatedAt: new Date() } },
    );
    const def = eventEngine.resolveOreDef(rw.oreKey);
    return { text: `${def?.emoji || "⛏️"} ${def?.name || rw.oreKey} ×${rw.qty}` };
  }
  if (rw.type === "backpackItem") {
    await client.miningProfilesCollection.updateOne(
      { userId, guildId },
      { $inc: { [`backpack.${rw.itemKey}`]: rw.qty }, $set: { updatedAt: new Date() } },
    );
    const def = backpackItemDef(rw.itemKey);
    return { text: `${def.emoji} ${def.name} ×${rw.qty}` };
  }
  if (rw.type === "title") {
    const res = await gameTitleService
      .grant(client, {
        userId,
        guildId,
        member,
        titleId: rw.titleId,
        announce: false,
        source: "event",
      })
      .catch((e) => logger.error(`event exchange grant title: ${e}`));
    return {
      text: `🏅 稱號「${titleName(rw.titleId)}」`,
      titleAward: { titleId: rw.titleId, newlyAdded: !!res?.newlyAdded },
    };
  }
  return { text: "獎勵" };
}

// all=true：一鍵換完，依持有量與剩餘上限一次換到最多份；否則換 count 份（預設 1）。
export async function redeem(
  client: Client,
  {
    userId,
    guildId,
    username,
    member,
    exchangeId,
    all = false,
    count = 1,
  }: ActorCtx & { exchangeId: string; all?: boolean; count?: number },
): Promise<
  | { ok: false; reason: "not_found" }
  | { ok: false; reason: "limit"; limit: number; used: number; exchange: EventExchange; cost: ExchangeCost }
  | {
      ok: false;
      reason: "insufficient";
      need: number;
      have: number;
      exchange: EventExchange;
      cost: ExchangeCost;
    }
  | {
      ok: false;
      reason: "too_many";
      count: number;
      max: number;
      have: number;
      /** 剩餘可兌換次數；null 表示不限 */
      remaining: number | null;
      exchange: EventExchange;
      cost: ExchangeCost;
    }
  | { ok: false; reason: "retry"; exchange: EventExchange; cost: ExchangeCost }
  | {
      ok: true;
      exchange: EventExchange;
      cost: ExchangeCost;
      times: number;
      costQty: number;
      rewardText: string;
      titleAward: { titleId: string; newlyAdded: boolean } | null;
      usedAfter: number;
      ownedAfter: number;
    }
> {
  const x = eventEngine.getEventExchangeById(exchangeId);
  if (!x) return { ok: false, reason: "not_found" };

  const profile = await getOrCreate(client, userId, guildId);
  const cost = costOf(x);
  const counts = profile.event_exchange_counts || {};
  const owned = ownedOf(profile, cost);
  const used = counts[x.id] || 0;
  const limit = x.limitPerUser || 0;

  if (limit > 0 && used >= limit) {
    return { ok: false, reason: "limit", limit, used, exchange: x, cost };
  }
  if (owned < x.cost.qty) {
    return { ok: false, reason: "insufficient", need: x.cost.qty, have: owned, exchange: x, cost };
  }

  // 稱號重複兌換沒有意義，一鍵換完也只換一份。
  const max = x.reward?.type === "title" ? 1 : maxTimes(x, owned, used);
  if (!all && count > max) {
    const remaining = limit > 0 ? limit - used : null;
    return { ok: false, reason: "too_many", count, max, have: owned, remaining, exchange: x, cost };
  }
  const times = all ? max : count;
  const costQty = x.cost.qty * times;

  // 原子：扣成本 + 計次，兩者同時受守衛（持有量足夠、剩餘上限夠換 times 份）
  const filter: Filter<MiningProfileDoc> = {
    userId,
    guildId,
    [`${cost.bag}.${cost.key}`]: { $gte: costQty },
  };
  if (limit > 0) {
    filter.$or = [
      { [`event_exchange_counts.${x.id}`]: { $lte: limit - times } },
      { [`event_exchange_counts.${x.id}`]: { $exists: false } },
    ];
  }
  const res = await client.miningProfilesCollection.updateOne(filter, {
    $inc: { [`${cost.bag}.${cost.key}`]: -costQty, [`event_exchange_counts.${x.id}`]: times },
    $set: { updatedAt: new Date() },
  });
  if (res.modifiedCount === 0) {
    return { ok: false, reason: "retry", exchange: x, cost };
  }

  const reward = await grantReward(client, { userId, guildId, username, member, exchange: x, times });
  return {
    ok: true,
    exchange: x,
    cost,
    times,
    costQty,
    rewardText: reward.text,
    titleAward: reward.titleAward || null,
    usedAfter: used + times,
    ownedAfter: owned - costQty,
  };
}
