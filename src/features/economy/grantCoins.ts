import "colors";
import type { Client } from "discord.js";
import type { WithId } from "mongodb";
import { coinSystem, guildClub } from "../../config";
import type { UserCoins, UserCoinsDoc } from "../../types/db";
import { fields, type Fields } from "../../types/mongo";
import type { MemberLike } from "../../utils/memberRoles";
import { getCoinTwitchSubBonus, getCoinServerBoostBonus } from "./coinMultiplier";
import { getTodayCoinsBySources } from "./dailyCoinCap";
import { getActiveBuffMultiplier } from "../shop/activeBuff";
import * as chatRewardBuffer from "./chatRewardBuffer";
import type { BufferedGrant } from "./chatRewardBuffer";
import * as worldEventBuffs from "../world_event/worldEventBuffs";
import { todayIso } from "./coinDate";
import bus from "../eventBus";

async function getGuildWorkMultiplier(
  client: Client,
  userId: string,
  guildId: string,
): Promise<number> {
  if (!guildClub?.enabled) return 1;
  if (!client.guildClubMembersCollection || !client.guildsClubCollection) return 1;
  const m = await client.guildClubMembersCollection
    .findOne({ userId, guildId })
    .catch(() => null);
  if (!m) return 1;
  const c = await client.guildsClubCollection
    .findOne({ guild_club_id: m.guild_club_id, disbanded_at: null })
    .catch(() => null);
  if (!c) return 1;
  const def = guildClub.levels.find((l) => l.level === c.level);
  const buff = (def?.buffs || []).find((b) => b.type === "work_income_multiplier");
  const value = buff?.value ?? 0;
  return value > 0 ? 1 + value : 1;
}

const MSG_VOICE_SOURCES = ["message", "voice"];
const CHAT_SOURCES = ["message", "voice", "reaction"];
const CASINO_SOURCES = ["bet", "payout"];
const SINK_SOURCES = ["shop_buy", "auction_bid", "wealth_tax", "transfer_out", "transfer_fee", "deposit_lock", "deposit_penalty", "stock_buy", "stock_fee", "stock_tax", "stock_daytrade_tax", "stock_div_tax", "stock_insider_fee", "stock_short_margin", "event_host_lock", "event_fund_donate", "invite_clawback", "duel_stake", "stone_appraisal", "market_buy", "market_escrow", "market_bid", "bulk_escrow", "bulk_sell_buy", "listing_fee", "renew_fee", "swap_fee", "farm_plant", "farm_expand", "barter_fee", "guild_create", "guild_donate", "guild_warehouse_fee", "guild_consign_buy", "quest_reroll", "quest_skip", "steal_loss", "bounty_escrow", "bounty_place_escrow", "bounty_fine", "bail", "detective_fee", "detective_crooked", "detective_arale", "detective_catch_lose", "detective_penalty", "detective_counterrob", "revenge_pay", "gold_buy", "savings_deposit", "loan_repay"];
const PEER_SOURCES = ["transfer_in", "transfer_out", "transfer_refund", "deposit_lock", "deposit_release", "event_prize", "event_refund", "event_fund_refund", "event_fund_host_share", "auction_payout", "auction_refund", "duel_payout", "duel_refund", "market_payout", "market_refund", "bulk_payout", "bulk_refund", "bulk_sell_payout", "steal_gain", "bounty_payout", "bounty_refund", "bounty_fine_reward", "bounty_victim_compensation", "revenge_win"];
const FLAT_REWARD_SOURCES = ["welfare", "quest_daily", "quest_weekly", "quest_event", "stock_sell", "stock_dividend", "stock_short_settle", "stock_delist_settlement", "stock_raffle_prize", "stock_rebate", "invite_reward", "invite_welcome", "mining_sell", "work", "dungeon", "donation", "encounter", "farm_harvest", "farm_raid", "farm_sell", "boss_loot", "boss_killer", "boss_kill_bonus", "boss_first_strike", "boss_participation", "boss_treasure", "boss_event", "guild_create_refund", "guild_donate_refund", "guild_disband_payout", "deposit_interest", "survey", "fund_payout", "gold_sell", "gold_overflow", "savings_withdraw", "savings_interest", "loan_out", "detective_catch_win", "detective_reward"];

/**
 * 金幣寫入的唯一入口。回傳 null = 沒有實際入帳（系統關閉、金額 0、撞到每日上限、
 * 不允許的扣款來源）。聊天類來源會改走 buffer，回傳的是 BufferedGrant（沒有倍率欄位）。
 */
async function grantCoins(
  client: Client,
  opts: grantCoins.Opts,
): Promise<grantCoins.Result | BufferedGrant | null> {
  if (!coinSystem?.enabled) return null;
  if (!client.userCoinsCollection) return null;
  if (!client.coinTransactionsCollection) return null;
  if (!opts?.source) return null;

  const today = todayIso();

  let amount = Math.floor(opts.amount || 0);
  if (amount === 0 && opts.source !== "admin") return null;

  // 聊天/語音/表情金幣走 buffer（每日上限 + threshold flush），減少每則訊息一筆 DB 寫入
  if (
    coinSystem?.chatBuffer?.enabled !== false &&
    CHAT_SOURCES.includes(opts.source) &&
    amount > 0
  ) {
    return chatRewardBuffer.addToBuffer(client, { ...opts, amount });
  }

  // 任何會扣款的非聊天 grant，先把該玩家的聊天 buffer flush，確保餘額包含已累積金額
  if (amount < 0 && opts.userId && opts.guildId) {
    await chatRewardBuffer
      .flushUserBuffer(client, opts.userId, opts.guildId, { reason: "pre_debit" })
      .catch(() => {});
  }
  if (
    amount < 0 &&
    opts.source !== "admin" &&
    !CASINO_SOURCES.includes(opts.source) &&
    !SINK_SOURCES.includes(opts.source)
  ) {
    return null;
  }

  // 倍率（admin / casino / sink / peer-transfer 都不套用）
  const skipMultipliers =
    opts.source === "admin" ||
    CASINO_SOURCES.includes(opts.source) ||
    SINK_SOURCES.includes(opts.source) ||
    PEER_SOURCES.includes(opts.source) ||
    FLAT_REWARD_SOURCES.includes(opts.source);
  const twitchInfo = skipMultipliers
    ? { multiplier: 1, name: null }
    : getCoinTwitchSubBonus(opts.member, opts.source);
  const boostInfo = skipMultipliers
    ? { multiplier: 1, name: null }
    : getCoinServerBoostBonus(opts.member, opts.source);
  const baseAmount = amount;
  const stackingMode = coinSystem?.bonusStackingMode === "max" ? "max" : "multiply";
  const baseMultiplier =
    stackingMode === "max"
      ? Math.max(twitchInfo.multiplier, boostInfo.multiplier)
      : twitchInfo.multiplier * boostInfo.multiplier;
  // 商店金幣加成 buff（只在正向獲得時生效，purchase/casino bet 不 buff）
  const buffMultiplier = skipMultipliers || amount <= 0 || opts.source === "shop_buy"
    ? 1
    : await getActiveBuffMultiplier(client, opts.userId, opts.guildId, "coin_boost").catch(() => 1);
  // 公會打工加成（只在 source === "work" 時生效，與其他倍率累乘）
  const guildWorkMultiplier =
    opts.source === "work" && amount > 0
      ? await getGuildWorkMultiplier(client, opts.userId, opts.guildId).catch(() => 1)
      : 1;
  // 世界事件金幣加成（依 source 對應的 *_price_pct / income_pct / coin_pct）
  const worldEventMult = skipMultipliers || amount <= 0
    ? 1
    : worldEventBuffs.getCoinMultiplierForSource(opts.source);
  const totalMultiplier = baseMultiplier * buffMultiplier * guildWorkMultiplier * worldEventMult;
  if (totalMultiplier > 1 && amount > 0) {
    amount = Math.floor(amount * totalMultiplier);
  }

  // 每日上限：發言+語音合計
  if (MSG_VOICE_SOURCES.includes(opts.source)) {
    const cap = coinSystem.messageVoiceDailyCap ?? 30;
    const earnedToday = await getTodayCoinsBySources(
      client,
      opts.userId,
      opts.guildId,
      MSG_VOICE_SOURCES
    );
    if (earnedToday >= cap) return null;
    if (earnedToday + amount > cap) {
      amount = cap - earnedToday;
    }
  }

  // 表情每日上限（獨立額度）
  if (opts.source === "reaction") {
    const cap = coinSystem.reaction?.dailyCapPerUser ?? 10;
    const earnedToday = await getTodayCoinsBySources(
      client,
      opts.userId,
      opts.guildId,
      ["reaction"]
    );
    if (earnedToday >= cap) return null;
    if (earnedToday + amount > cap) {
      amount = cap - earnedToday;
    }
  }

  if (amount === 0) return null;

  // Transaction 紀錄
  client.coinTransactionsCollection
    .insertOne({
      userId: opts.userId,
      guildId: opts.guildId,
      amount,
      source: opts.source,
      meta: opts.meta || {},
      date: today,
      createdAt: new Date(),
    })
    .catch((e) =>
      console.log(`[ERROR] insert coin transaction: ${e}`.red)
    );

  const inc: Record<string, number> = {
    totalCoins: amount,
    [`coinsFrom_${opts.source}`]: amount,
  };
  if (amount > 0) inc.lifetimeCoins = amount;
  if (amount < 0) inc.lifetimeSpent = -amount;

  const set: Fields<UserCoins> = {
    updatedAt: new Date(),
  };
  if (opts.username !== undefined) set.username = opts.username;
  if (opts.avatarHash !== undefined) set.avatarHash = opts.avatarHash;

  const after = await client.userCoinsCollection.findOneAndUpdate(
    { userId: opts.userId, guildId: opts.guildId },
    {
      $inc: inc,
      $set: fields<UserCoins>(set),
      $setOnInsert: fields<UserCoins>({
        userId: opts.userId,
        guildId: opts.guildId,
        createdAt: new Date(),
      }),
    },
    { upsert: true, returnDocument: "after" }
  );

  if (!after) return null;

  // 賭場單筆 bet/payout 不印 log（量太大）；用戶賺金幣也不印，只記錄扣款
  if (!CASINO_SOURCES.includes(opts.source) && amount < 0) {
    console.log(
      `[COIN] ${opts.username || opts.userId} ${amount} (from ${opts.source})`.yellow
    );
  }

  // 任務 / 稱號等副作用一律由 coin.delta 的訂閱者處理（見 events/ready/coinQuestListener.js），
  // 這裡只負責錢。member / username 一起帶出去，訂閱者才發得出完成通知。
  bus.emit("coin.delta", {
    userId: opts.userId,
    guildId: opts.guildId,
    delta: amount,
    source: opts.source,
    meta: opts.meta || {},
    member: opts.member,
    username: opts.username,
  });

  return {
    granted: amount,
    baseAmount,
    multiplier: totalMultiplier,
    twitchSubName: twitchInfo.name,
    twitchSubMultiplier: twitchInfo.multiplier,
    boostBonusName: boostInfo.name,
    boostBonusMultiplier: boostInfo.multiplier,
    guildWorkMultiplier,
    doc: after,
  };
}

// grantCoins 走 `export =`（約 100 個呼叫端都是 require() 後直接當函式呼叫），而
// `export =` 的模組不能同時有具名 export（TS2309），所以型別掛在同名 namespace 上。
declare namespace grantCoins {
  interface Opts {
    userId: string;
    guildId: string;
    /** 金流來源，決定倍率、上限與副作用；新增來源要同步 coinHistory 的 sourceLabels */
    source: string;
    amount?: number;
    meta?: Record<string, unknown>;
    member?: MemberLike;
    username?: string;
    avatarHash?: string | null;
  }

  interface Result {
    granted: number;
    baseAmount: number;
    multiplier: number;
    twitchSubName: string | null;
    twitchSubMultiplier: number;
    boostBonusName: string | null;
    boostBonusMultiplier: number;
    guildWorkMultiplier: number;
    doc: WithId<UserCoinsDoc>;
  }
}

export = grantCoins;
