import crypto from "crypto";
import { DateTime } from "luxon";
import type { Client } from "discord.js";
import type { MemberLike } from "../../utils/memberRoles";
import type { Collection, WithId } from "mongodb";
import { theft, town } from "../../config";
import grantCoins from "../economy/grantCoins";
import * as buffResolver from "../buff/buffResolver";
import * as townRoles from "../town/roles";
import * as theftProfile from "./theftProfile";
import type { WantedDoc, TheftLogDoc, TheftLogType } from "../../types/db";
import logger = require("../../utils/logger");

const clamp = (v: number, lo: number, hi: number): number => Math.max(lo, Math.min(hi, v));

/** 錢包級距：每一段只抽該段比例（upTo 為 null 代表最後一段無上限） */
interface StealBracket {
  upTo: number | null;
  pct: number;
}

/** 報案可挑的偵探分級（config: theft.report.tiers；只有王牌偵探有 specialEvents） */
export interface ReportTier {
  key: string;
  name: string;
  emoji: string;
  fee: number;
  investigateRate: number;
  investigateRateStale: number;
  goodEventChance: number;
  badEventChance: number;
  desc?: string;
  specialEvents?: { key: string; chance: number; loss?: number }[];
}

/** 逃亡小遊戲的一條路線（config: theft.escapeRun.routes） */
interface FleeRoute {
  key: string;
  emoji: string;
  name: string;
  riskMul: number;
  advance: number;
}

/** 加權隨機清單的一項（事件表、看門狗引開文案） */
interface WeightedEntry {
  key: string;
  weight?: number;
}

/** 逃亡小遊戲某一關的即時風險，送給 view 畫路線按鈕 */
export interface FleeStage {
  distance: number;
  distanceToClear: number;
  routes: {
    key: string;
    emoji: string;
    name: string;
    advance: number;
    catchRate: number;
  }[];
}

// 累進級距：每一段錢包只抽該段的比例，越後面的錢比例越低。
// 大戶總額仍隨財富上升，但邊際遞減，避免鯨魚一次被搬空。
function grossSteal(wallet: number, brackets: StealBracket[] | undefined): number {
  if (!Array.isArray(brackets) || !brackets.length) return 0;
  let prev = 0;
  let total = 0;
  for (const b of brackets) {
    const upper = b.upTo == null ? Infinity : b.upTo;
    const width = Math.max(0, Math.min(wallet, upper) - prev);
    total += width * (b.pct || 0);
    prev = upper;
    if (wallet <= upper) break;
  }
  return Math.floor(total);
}

function cfg() {
  return theft;
}
function tz(): string {
  return cfg().timezone || "Asia/Taipei";
}
function dayKey(): string {
  // toISODate() 只有在時區設定不合法時才回 null
  return DateTime.now().setZone(tz()).toISODate() as string;
}
function dayStart(): Date {
  return DateTime.now().setZone(tz()).startOf("day").toJSDate();
}

// 非阻塞觸發盜賊類稱號解鎖檢查（慣竊 / 賞金獵人）。
function checkTheftTitles(
  client: Client,
  userId: string,
  guildId: string,
  member?: MemberLike
): void {
  try {
    // lazy require 刻意保留：gameTitleService 會反向依賴盜賊統計，改成頂層 import 會成環
    require("../gameTitles/gameTitleService")
      .check(client, { userId, guildId, member }, ["theft"])
      .catch(() => {});
  } catch (_) {
    /* gameTitleService 未載入就靜默 */
  }
}

async function getWallet(
  client: Client,
  userId: string,
  guildId: string
): Promise<{ balance: number; createdAt: Date | null }> {
  const doc = await client.userCoinsCollection
    .findOne({ userId, guildId })
    .catch(() => null);
  return { balance: doc?.totalCoins || 0, createdAt: doc?.createdAt || null };
}

async function activeWanted(
  client: Client,
  userId: string,
  guildId: string
): Promise<WithId<WantedDoc> | null> {
  return client.wantedListCollection
    .findOne({ userId, guildId, status: "wanted" })
    .catch(() => null);
}

// ── 治安基金：犯罪者繳的錢（贖罪金燒掉那半 + 自首保釋）累積，週結算發給榜首獵人 ──
function fundKey(guildId: string): string {
  return `theft_fund:${guildId}`;
}
// Counters 共用一個 index signature 型別（欄位推成 unknown），$inc 與讀取都吃不下數字，
// 所以在這裡宣告治安基金那一筆的實際形狀。
interface FundCounter {
  _id: string;
  pool?: number;
  updatedAt?: Date;
}

function fundCounters(client: Client): Collection<FundCounter> {
  return client.countersCollection as unknown as Collection<FundCounter>;
}

async function addToFund(client: Client, guildId: string, amount: number): Promise<void> {
  if (!client.countersCollection || !(amount > 0)) return;
  await fundCounters(client)
    .updateOne(
      { _id: fundKey(guildId) },
      { $inc: { pool: amount }, $set: { updatedAt: new Date() } },
      { upsert: true }
    )
    .catch(() => {});
}
async function getFund(client: Client, guildId: string): Promise<number> {
  if (!client.countersCollection) return 0;
  const doc = await fundCounters(client)
    .findOne({ _id: fundKey(guildId) })
    .catch(() => null);
  return doc?.pool || 0;
}
// 週結算：本週逮捕人數最多的獵人依名次權重瓜分整池，池歸零。無人可領則累積到下週。
// 排名以「逮捕人數」為主，人數相同再比賞金收入。
interface FundWinner {
  userId: string;
  rank: number;
  amount: number;
  earned: number;
  hunts: number;
}

export type PayoutResult =
  | { paid: false; pool: number; reason: "empty" | "no_hunter" }
  | { paid: true; pool: number; winners: FundWinner[] };

async function payoutWeeklyFund(client: Client, guildId: string): Promise<PayoutResult | null> {
  const f = cfg().fund || {};
  if (!client.countersCollection || !client.theftLogsCollection) return null;
  const pool = await getFund(client, guildId);
  if (pool < (f.minPool ?? 1)) return { paid: false, pool, reason: "empty" };

  const shares = f.shares && f.shares.length ? f.shares : [1];
  const since = new Date(Date.now() - (f.weekWindowMs ?? 604800000));
  const agg = (await client.theftLogsCollection
    .aggregate<{ _id: string; earned: number; hunts: number }>([
      { $match: { guildId, type: "hunt", success: true, ts: { $gte: since } } },
      { $group: { _id: "$actor_id", earned: { $sum: "$amount" }, hunts: { $sum: 1 } } },
      { $sort: { hunts: -1, earned: -1 } },
      { $limit: shares.length },
    ])
    .toArray()
    .catch(() => [])) as { _id: string; earned: number; hunts: number }[];
  if (!agg.length) return { paid: false, pool, reason: "no_hunter" };

  // 名次不足時把權重重新歸一化，確保整池發完；餘數歸榜首。
  const weights = shares.slice(0, agg.length);
  const weightSum = weights.reduce((s, w) => s + w, 0) || 1;
  const amounts = weights.map((w) => Math.floor((pool * w) / weightSum));
  amounts[0] += pool - amounts.reduce((s, a) => s + a, 0);

  const winners = agg.map((row, i) => ({
    userId: row._id,
    rank: i + 1,
    amount: amounts[i],
    earned: row.earned,
    hunts: row.hunts,
  }));

  for (const w of winners) {
    if (w.amount <= 0) continue;
    await grantCoins(client, {
      userId: w.userId,
      guildId,
      amount: w.amount,
      source: "fund_payout",
      meta: { reason: "weekly_bounty_hunter", rank: w.rank, hunts: w.hunts },
    }).catch(() => {});
  }
  await client.countersCollection
    .updateOne({ _id: fundKey(guildId) }, { $set: { pool: 0, updatedAt: new Date() } })
    .catch(() => {});
  return { paid: true, pool, winners };
}

type LogInput = Omit<TheftLogDoc, "day" | "ts"> & { type: TheftLogType };

async function logEvent(client: Client, doc: LogInput) {
  return client.theftLogsCollection
    .insertOne({ ...doc, day: dayKey(), ts: new Date() })
    .catch((e) => logger.warn(`[THEFT] log insert 失敗：${e.message}`));
}

// 釋放託管的賞金（脫罪 / 到期時）：
//   一般通緝＝通緝犯自己凍結的錢 → 退還本人；
//   懸賞通緝（funded_by＝報案人出的錢）→ 進治安基金，不退兇手也不退報案人。
async function releaseEscrowedBounty(
  client: Client,
  wanted: WantedDoc,
  reason: string
): Promise<void> {
  if (!(wanted.bounty > 0)) return;
  if (wanted.funded_by) {
    await addToFund(client, wanted.guildId, wanted.bounty);
    return;
  }
  await grantCoins(client, {
    userId: wanted.userId,
    guildId: wanted.guildId,
    username: wanted.username ?? undefined,
    amount: wanted.bounty,
    source: "bounty_refund",
    meta: { reason, wantedId: wanted.wanted_id },
  }).catch(() => {});
}

// ── /偷竊 ─────────────────────────────────────────────
export type StealResult =
  | { ok: false; reason: "disabled" | "self_wanted" | "target_newbie" | "race" | "role_forbidden" }
  | { ok: false; reason: "parole"; until: number }
  | { ok: false; reason: "no_bounty_funds"; need: number; have: number }
  | { ok: false; reason: "daily_limit"; dailyLimit: number; todayCount: number }
  | { ok: false; reason: "pair_cooldown"; readyAt: number }
  | { ok: false; reason: "target_poor"; minWallet: number }
  | { ok: false; reason: "target_maxed" }
  | { ok: false; reason: "target_watchdog"; pairReadyAt: number | null }
  | {
      ok: true;
      success: true;
      stolen: number;
      net: number;
      rake: number;
      usedCloak: boolean;
      watchdogDistracted: string | null;
      notoriety: number;
      stealCap: number;
      cappedByNotoriety: boolean;
      newBalance: number | null;
    }
  | {
      ok: true;
      success: false;
      fleeing: false;
      stung: boolean;
      bounty: number;
      expiresAt: number;
    }
  | {
      ok: true;
      success: false;
      fleeing: true;
      stung: boolean;
      token: string;
      bounty: number;
      stage: FleeStage;
    };

async function steal(
  client: Client,
  {
    guildId,
    actorId,
    actorName,
    targetId,
    targetName,
    member,
  }: {
    guildId: string;
    actorId: string;
    actorName: string;
    targetId: string;
    targetName?: string;
    member?: MemberLike;
  }
): Promise<StealResult> {
  const c = cfg();
  if (!c.enabled || !client.wantedListCollection || !client.theftLogsCollection) {
    return { ok: false, reason: "disabled" };
  }
  const s = c.steal || {};

  // 逼逼鎮身分：捕快和良民這週不能偷
  const actorRole = await townRoles.getRole(client, actorId, guildId);
  if (actorRole === "constable" || actorRole === "civilian") {
    return { ok: false, reason: "role_forbidden" };
  }

  // 自己通緝中 / 逃亡中不可偷
  const ongoing = await client.wantedListCollection
    .findOne({ userId: actorId, guildId, status: { $in: ["wanted", "fleeing", "resolving"] } })
    .catch(() => null);
  if (ongoing) {
    return { ok: false, reason: "self_wanted" };
  }

  // 自首後的假釋觀察期：期間不能再犯，代價從「純扣錢」延伸為時間成本
  const actorProf = await theftProfile.getOrCreate(client, actorId, guildId);
  if ((actorProf.parole_until || 0) > Date.now()) {
    return { ok: false, reason: "parole", until: actorProf.parole_until ?? 0 };
  }

  // 賞金本金門檻：錢包須付得起失風的託管賞金
  const actorWallet = await getWallet(client, actorId, guildId);
  const bountyMin = c.bountyMin ?? 300;
  if (actorWallet.balance < bountyMin) {
    return { ok: false, reason: "no_bounty_funds", need: bountyMin, have: actorWallet.balance };
  }

  // 每日次數
  const dailyLimit = c.dailyLimit ?? 3;
  const todaySteals = await client.theftLogsCollection
    .countDocuments({ guildId, type: "steal", actor_id: actorId, ts: { $gte: dayStart() } })
    .catch(() => 0);
  if (todaySteals >= dailyLimit) {
    return { ok: false, reason: "daily_limit", dailyLimit, todayCount: todaySteals };
  }

  // 同目標冷卻
  const pairCdMs = c.samePairCooldownMs ?? 0;
  if (pairCdMs > 0) {
    const recent = await client.theftLogsCollection
      .findOne(
        { guildId, type: "steal", actor_id: actorId, target_id: targetId },
        { sort: { ts: -1 } }
      )
      .catch(() => null);
    if (recent?.ts) {
      const readyAt = new Date(recent.ts).getTime() + pairCdMs;
      if (Date.now() < readyAt) return { ok: false, reason: "pair_cooldown", readyAt };
    }
  }

  // 目標保護
  const targetWallet = await getWallet(client, targetId, guildId);
  const newbieDays = c.newbieProtectDays ?? 7;
  if (!targetWallet.createdAt) {
    return { ok: false, reason: "target_newbie" };
  }
  const ageDays = DateTime.now().diff(DateTime.fromJSDate(targetWallet.createdAt), "days").days;
  if (ageDays < newbieDays) {
    return { ok: false, reason: "target_newbie" };
  }
  const minWallet = c.minTargetWallet ?? 500;
  if (targetWallet.balance < minWallet) {
    return { ok: false, reason: "target_poor", minWallet };
  }

  const targetProfile = await theftProfile.getOrCreate(client, targetId, guildId);

  // 當日被偷上限（免費保護，先擋）——已被偷滿就不該再白白消耗看門狗
  const maxStolen = c.maxStolenPerDayPerTarget ?? 3;
  const targetStolenToday = await client.theftLogsCollection
    .countDocuments({
      guildId,
      type: "steal",
      target_id: targetId,
      success: true,
      ts: { $gte: dayStart() },
    })
    .catch(() => 0);
  if (targetStolenToday >= maxStolen) {
    return { ok: false, reason: "target_maxed" };
  }

  // 看門狗：最後一道防線，有 watchdogBlockRate 機率擋下（非必定）。
  //   擋下 → 消耗一隻、回 target_watchdog；
  //   沒擋下 → 看門狗被引開（食物 / 睡著 / 追貓），小偷趁隙得手，狗沒消耗、留著下次守。
  let watchdogDistracted: string | null = null;
  if ((targetProfile.watchdog_count || 0) > 0) {
    if (Math.random() < (c.defense?.watchdogBlockRate ?? 0.7)) {
      await client.theftProfilesCollection.updateOne(
        { userId: targetId, guildId },
        { $inc: { watchdog_count: -1 }, $set: { updatedAt: new Date() } }
      );
      // 被狗擋下仍算一次出手：記 steal log，照樣吃每日次數與同目標冷卻
      // （但不上通緝、不加惡名——被擋下不算失風）
      await logEvent(client, {
        guildId,
        type: "steal",
        actor_id: actorId,
        target_id: targetId,
        success: false,
        amount: 0,
        watchdog: true,
      });
      return {
        ok: false,
        reason: "target_watchdog",
        pairReadyAt: pairCdMs > 0 ? Date.now() + pairCdMs : null,
      };
    }
    watchdogDistracted = pickWeighted(c.defense?.distractions) || "lured";
  }

  // 成功率
  const notoriety = actorProf.notoriety_effective || 0;
  let rate = (s.baseRate ?? 0.55) + Math.min(
    notoriety * (s.notorietyRatePer ?? 0.01),
    s.notorietyRateCap ?? 0.15
  );
  // 夜行衣（攻方，消耗一次）
  const usedCloak = (actorProf.night_cloak_count || 0) > 0;
  if (usedCloak) rate += c.defense?.cloakRate ?? 0.15;
  // 保險箱（守方，降低被偷率）
  if (theftProfile.safeboxActive(targetProfile)) rate -= c.defense?.safeboxRate ?? 0.2;
  if ((await townRoles.getRole(client, targetId, guildId)) === "civilian") rate -= town.roles.civilianDefense;
  rate = clamp(rate, s.minRate ?? 0.15, s.maxRate ?? 0.85);

  // 釣魚執法：報案偵探幫目標設的陷阱 → 這次偷竊必定失手、當場失風
  const stung = (targetProfile.sting_count || 0) > 0;
  const success = !stung && Math.random() < rate;

  if (usedCloak) {
    await client.theftProfilesCollection.updateOne(
      { userId: actorId, guildId },
      { $inc: { night_cloak_count: -1 }, $set: { updatedAt: new Date() } }
    );
  }
  if (stung) {
    await client.theftProfilesCollection.updateOne(
      { userId: targetId, guildId },
      { $inc: { sting_count: -1 }, $set: { updatedAt: new Date() } }
    );
  }

  if (success) {
    // 上限用惡名解鎖：新手封在 baseCap，越資深的慣竊才偷得到大額
    const hardCap = s.hardCap ?? 12000;
    const stealCap = Math.min(
      (s.baseCap ?? 3000) + notoriety * (s.capPerNotoriety ?? 300),
      hardCap
    );
    const gross = grossSteal(targetWallet.balance, s.brackets as StealBracket[] | undefined);
    let stolen = clamp(gross, s.stealMin ?? 100, stealCap);
    stolen = Math.min(stolen, targetWallet.balance);
    // 被惡名上限壓住（且還有成長空間）→ 提示玩家再有名一點能偷更多
    const cappedByNotoriety = gross > stealCap && stealCap < hardCap;
    const rake = Math.floor(stolen * (s.blackMarketRakePct ?? 0.2));
    const net = stolen - rake;

    const debit = await grantCoins(client, {
      userId: targetId,
      guildId,
      username: targetName,
      amount: -stolen,
      source: "steal_loss",
      meta: { actorId },
    });
    if (!debit) return { ok: false, reason: "race" };

    const credit = await grantCoins(client, {
      userId: actorId,
      guildId,
      username: actorName,
      amount: net,
      source: "steal_gain",
      member,
      meta: { targetId, gross: stolen, rake },
    });

    await client.theftProfilesCollection.updateOne(
      { userId: actorId, guildId },
      {
        $inc: { lifetime_stolen: stolen, steal_success: 1 },
        $set: { last_steal_date: dayKey(), updatedAt: new Date() },
      }
    );
    await theftProfile.adjustNotoriety(client, actorId, guildId, c.notoriety?.successGain ?? 1);
    await logEvent(client, {
      guildId,
      type: "steal",
      actor_id: actorId,
      target_id: targetId,
      success: true,
      amount: stolen,
      net,
    });

    checkTheftTitles(client, actorId, guildId, member);

    return {
      ok: true as const,
      success: true as const,
      stolen,
      net,
      rake,
      usedCloak,
      watchdogDistracted,
      notoriety,
      stealCap,
      cappedByNotoriety,
      newBalance: credit?.doc?.totalCoins ?? null,
    };
  }

  // 失手 → 記一次失手、惡名 +failGain（賞金先算好但尚未扣，等被逮才託管）
  await client.theftProfilesCollection.updateOne(
    { userId: actorId, guildId },
    { $inc: { steal_fail: 1 }, $set: { last_steal_date: dayKey(), updatedAt: new Date() } }
  );
  const settledNotoriety = await theftProfile.adjustNotoriety(
    client,
    actorId,
    guildId,
    c.notoriety?.failGain ?? 2
  );

  const b = c.bounty || {};
  const currentWallet = (await getWallet(client, actorId, guildId)).balance;
  let bounty = clamp(
    Math.floor(
      (b.base ?? 500) +
        settledNotoriety * (b.perNotoriety ?? 50) +
        (actorProf.lifetime_stolen || 0) * (b.stolenPct ?? 0.05)
    ),
    bountyMin,
    Math.min(b.max ?? 8000, currentWallet)
  );

  // 失手 → 不立刻通緝：先進入「逃亡」小遊戲，甩開就清白脫身，被逮 / 逾時才上通緝榜
  const e = fleeCfg();
  const wantedTtlMs = (b.wantedTtlHours ?? 48) * 3600 * 1000;
  const fleeToken = crypto.randomUUID();
  await client.wantedListCollection.updateOne(
    { userId: actorId, guildId },
    {
      $set: {
        wanted_id: crypto.randomUUID(),
        userId: actorId,
        guildId,
        username: actorName,
        status: "fleeing",
        bounty,
        reason_target_id: targetId,
        notoriety_at: settledNotoriety,
        created_at: new Date(),
        expires_at: new Date(Date.now() + wantedTtlMs),
        hunt_cooldown_until: 0,
        escaped_hunters: [],
        escape_count: 0,
        flee: {
          distance: 0,
          token: fleeToken,
          expires_at: new Date(Date.now() + (e.runExpiresMs ?? 600000)),
        },
        updated_at: new Date(),
      },
      // 自己偷竊失風＝自己出賞金：清掉上一輪可能殘留的懸賞標記（別人出錢的 funded_by）
      $unset: { caught_by: "", caught_at: "", funded_by: "" },
    },
    { upsert: true }
  );
  await logEvent(client, {
    guildId,
    type: "steal",
    actor_id: actorId,
    target_id: targetId,
    success: false,
    amount: 0,
  });

  // 逃亡系統未啟用 → 退回舊行為：立刻通緝（當場凍結賞金）
  if (!e.enabled || !fleeRoutes(e).length) {
    const w = await becomeWanted(client, { userId: actorId, guildId, username: actorName });
    return {
      ok: true as const,
      success: false as const,
      fleeing: false as const,
      stung,
      bounty: w?.bounty ?? bounty,
      expiresAt: w?.expiresAt ?? Date.now() + wantedTtlMs,
    };
  }

  return {
    ok: true as const,
    success: false as const,
    fleeing: true as const,
    stung,
    token: fleeToken,
    bounty,
    stage: fleeStageInfo(e, 0),
  };
}

// ── /追捕 ─────────────────────────────────────────────
export type HuntResult =
  | { ok: false; reason: "disabled" | "self" | "not_wanted" | "already_failed" | "race" }
  | { ok: false; reason: "hunt_cooldown"; readyAt: number }
  | { ok: false; reason: "daily_limit"; dailyLimit: number; todayCount: number }
  | {
      ok: true;
      success: false;
      escaped: true;
      escapeCount: number;
      clearAt: number;
      hunterAtk: number;
      wantedAtk: number;
      bounty: number;
    }
  | {
      ok: true;
      success: false;
      hunterAtk: number;
      wantedAtk: number;
      bounty: number;
      cooldownUntil: number;
      escapeCount: number;
      clearAt: number;
    }
  | {
      ok: true;
      success: true;
      bounty: number;
      fine: number;
      hunterFineShare: number;
      constableBonus: number;
      hunterAtk: number;
      wantedAtk: number;
      hunterBalance: number | null;
    };

async function huntWanted(
  client: Client,
  {
    guildId,
    hunterId,
    hunterName,
    wantedUserId,
    member,
  }: {
    guildId: string;
    hunterId: string;
    hunterName?: string;
    wantedUserId: string;
    member?: MemberLike;
  }
): Promise<HuntResult> {
  const c = cfg();
  if (!c.enabled || !client.wantedListCollection) return { ok: false, reason: "disabled" };
  const h = c.hunt || {};

  if (hunterId === wantedUserId) return { ok: false, reason: "self" };

  const wanted = await activeWanted(client, wantedUserId, guildId);
  if (!wanted) return { ok: false, reason: "not_wanted" };

  // 逃脫冷卻：上一次有人追捕失敗後，通緝犯躲起來一陣子，期間任何人都不能追捕
  if (wanted.hunt_cooldown_until && Date.now() < wanted.hunt_cooldown_until) {
    return { ok: false, reason: "hunt_cooldown", readyAt: wanted.hunt_cooldown_until };
  }

  // 每人只有一次機會：追捕失敗過的獵人，這次通緝期間不能再追同一人
  if ((wanted.escaped_hunters || []).includes(hunterId)) {
    return { ok: false, reason: "already_failed" };
  }

  const constable = (await townRoles.getRole(client, hunterId, guildId)) === "constable";
  const huntLimit = (h.dailyLimit ?? 3) + (constable ? town.roles.constableExtraHunts : 0);
  const todayHunts = await client.theftLogsCollection
    .countDocuments({ guildId, type: "hunt", actor_id: hunterId, ts: { $gte: dayStart() } })
    .catch(() => 0);
  if (todayHunts >= huntLimit) {
    return { ok: false, reason: "daily_limit", dailyLimit: huntLimit, todayCount: todayHunts };
  }

  // 鎖定，避免同一通緝被兩人同時處理
  const locked = await client.wantedListCollection.findOneAndUpdate(
    { userId: wantedUserId, guildId, status: "wanted" },
    { $set: { status: "resolving", updated_at: new Date() } },
    { returnDocument: "after" }
  );
  if (!locked) return { ok: false, reason: "race" };

  const [hunterAtk, wantedAtk] = await Promise.all([
    buffResolver.getEffectiveAtk(client, hunterId, guildId).catch(() => 0),
    buffResolver.getEffectiveAtk(client, wantedUserId, guildId).catch(() => 0),
  ]);
  const rate = clamp(
    (h.baseRate ?? 0.5) + (hunterAtk - wantedAtk) * (h.atkDiffScale ?? 0.003),
    h.minRate ?? 0.2,
    h.maxRate ?? 0.8
  );
  const success = Math.random() < rate;

  if (!success) {
    await logEvent(client, {
      guildId,
      type: "hunt",
      actor_id: hunterId,
      target_id: wantedUserId,
      success: false,
      amount: 0,
    });

    const escapeCount = (wanted.escape_count || 0) + 1;
    const clearAt = h.escapeClearCount ?? 5;

    // 逃脫達上限 → 成功脫罪：釋放託管賞金（自己的錢退還／懸賞金進基金）、惡名 −1、通緝解除
    if (escapeCount >= clearAt) {
      await releaseEscrowedBounty(client, wanted, "escaped_free");
      await client.wantedListCollection.updateOne(
        { userId: wantedUserId, guildId },
        { $set: { status: "escaped", escape_count: escapeCount, updated_at: new Date() } }
      );
      await theftProfile
        .adjustNotoriety(client, wantedUserId, guildId, -(c.notoriety?.expireLoss ?? 1))
        .catch(() => {});
      return {
        ok: true as const,
        success: false as const,
        escaped: true as const,
        escapeCount,
        clearAt,
        hunterAtk,
        wantedAtk,
        bounty: wanted.bounty,
      };
    }

    // 尚未脫罪：復原通緝、記下這名獵人（不能再追）、進入躲藏冷卻。
    // 惡名越高躲藏 CD 越短（老手優惠，能更快洗清通緝繼續行竊），但夾在下限之上。
    const wantedNotoriety = wanted.notoriety_at || 0;
    const cooldownMs = Math.max(
      (h.escapeCooldownBaseMs ?? 240000) -
        wantedNotoriety * (h.escapeCooldownDiscountPerNotorietyMs ?? 30000),
      h.escapeCooldownMinMs ?? 60000
    );
    const cooldownUntil = Date.now() + cooldownMs;
    await client.wantedListCollection.updateOne(
      { userId: wantedUserId, guildId },
      {
        $set: { status: "wanted", hunt_cooldown_until: cooldownUntil, updated_at: new Date() },
        $addToSet: { escaped_hunters: hunterId },
        $inc: { escape_count: 1 },
      }
    );
    return {
      ok: true as const,
      success: false as const,
      hunterAtk,
      wantedAtk,
      bounty: wanted.bounty,
      cooldownUntil,
      escapeCount,
      clearAt,
    };
  }

  // 抓到：託管賞金給獵人
  const payout = await grantCoins(client, {
    userId: hunterId,
    guildId,
    username: hunterName,
    amount: wanted.bounty,
    source: "bounty_payout",
    member,
    meta: { wantedUserId, wantedId: wanted.wanted_id },
  });

  // 捕快的追捕獎金由系統另外發，不從通緝犯身上扣
  const constableBonus = constable
    ? Math.min(Math.floor(wanted.bounty * town.roles.constableRewardBonus), town.roles.constableHuntBonusCap)
    : 0;
  const bonusGrant = constableBonus
    ? await grantCoins(client, {
        userId: hunterId,
        guildId,
        username: hunterName,
        amount: constableBonus,
        source: "constable_bonus",
        meta: { wantedUserId, wantedId: wanted.wanted_id },
      }).catch(() => null)
    : null;

  // 贖罪金：從通緝犯當下錢包扣，一半給獵人、一半銷毀
  const wantedWallet = (await getWallet(client, wantedUserId, guildId)).balance;
  const fine = Math.floor(wantedWallet * (h.caughtFinePct ?? 0.1));
  let hunterFineShare = 0;
  if (fine > 0) {
    const fineDebit = await grantCoins(client, {
      userId: wantedUserId,
      guildId,
      username: wanted.username ?? undefined,
      amount: -fine,
      source: "bounty_fine",
      meta: { hunterId },
    });
    if (fineDebit) {
      hunterFineShare = Math.floor(fine / 2);
      if (hunterFineShare > 0) {
        await grantCoins(client, {
          userId: hunterId,
          guildId,
          username: hunterName,
          amount: hunterFineShare,
          source: "bounty_fine_reward",
          member,
          meta: { wantedUserId },
        });
      }
      // 沒發給獵人的那半：一般通緝 → 進治安基金；懸賞通緝 → 補償出錢掛榜的報案人
      const otherHalf = fine - hunterFineShare;
      if (otherHalf > 0) {
        if (wanted.funded_by) {
          await grantCoins(client, {
            userId: wanted.funded_by,
            guildId,
            amount: otherHalf,
            source: "bounty_victim_compensation",
            meta: { culpritId: wantedUserId, wantedId: wanted.wanted_id },
          }).catch(() => {});
        } else {
          await addToFund(client, guildId, otherHalf);
        }
      }
    }
  }

  await client.wantedListCollection.updateOne(
    { userId: wantedUserId, guildId },
    { $set: { status: "caught", caught_by: hunterId, caught_at: new Date(), updated_at: new Date() } }
  );
  await theftProfile.adjustNotoriety(client, wantedUserId, guildId, -(c.notoriety?.caughtLoss ?? 2));
  await client.theftProfilesCollection.updateOne(
    { userId: hunterId, guildId },
    { $inc: { hunt_success: 1 }, $set: { updatedAt: new Date() } }
  );
  await logEvent(client, {
    guildId,
    type: "hunt",
    actor_id: hunterId,
    target_id: wantedUserId,
    success: true,
    amount: wanted.bounty + hunterFineShare,
  });

  checkTheftTitles(client, hunterId, guildId, member);

  return {
    ok: true as const,
    success: true as const,
    bounty: wanted.bounty,
    fine,
    hunterFineShare,
    constableBonus: bonusGrant ? constableBonus : 0,
    hunterAtk,
    wantedAtk,
    hunterBalance: bonusGrant?.doc?.totalCoins ?? payout?.doc?.totalCoins ?? null,
  };
}

// ── 自首 ─────────────────────────────────────────────
export type SurrenderResult =
  | { ok: false; reason: "disabled" | "bounty_no_surrender" | "not_wanted" }
  | { ok: false; reason: "surrender_needs_hunt"; need: number; have: number }
  | { ok: false; reason: "surrender_locked"; readyAt: number }
  | {
      ok: true;
      bail: number;
      refunded: number;
      bounty: number;
      disgorge: number;
      forfeitPct: number;
      repeatCount: number;
      paroleUntil: number;
    };

type SurrenderDenied = Extract<SurrenderResult, { ok: false }>;

// 自首前提；不能自首時回傳原因，可以就回 null
function surrenderDenied(active: Awaited<ReturnType<typeof activeWanted>>): SurrenderDenied | null {
  if (!active) return { ok: false, reason: "not_wanted" };
  const s = cfg().surrender || {};

  // 懸賞通緝（別人出錢掛的）不能自首洗白：只能被追捕、或撐到時效（賞金進基金）。
  if (active.funded_by) return { ok: false, reason: "bounty_no_surrender" };

  // 硬性前提：不管時間鎖 / 惡名優惠怎麼算，至少要被追捕過一次才能自首。
  // escape_count 為通緝期間被追捕失敗的次數，沒人挑戰過（0）就不准洗白。
  const minHunts = s.minHuntsBeforeSurrender ?? 0;
  if (minHunts > 0 && (active.escape_count || 0) < minHunts) {
    return {
      ok: false,
      reason: "surrender_needs_hunt",
      need: minHunts,
      have: active.escape_count || 0,
    };
  }

  // 剛上通緝榜的鎖定期：被通緝一段時間內不能立刻自首，留空窗給獵人出手。
  // 惡名越高鎖定期越短（老手優惠，能更早自首洗白），但夾在下限之上保留最短空窗。
  const baseLockMs = s.lockMs ?? 0;
  if (baseLockMs > 0) {
    const wantedAt = active.wanted_at ? new Date(active.wanted_at).getTime() : null;
    const lockMs = Math.max(
      baseLockMs - (active.notoriety_at || 0) * (s.lockDiscountPerNotorietyMs ?? 0),
      s.lockMinMs ?? 0
    );
    if (wantedAt && Date.now() - wantedAt < lockMs) {
      return { ok: false, reason: "surrender_locked", readyAt: wantedAt + lockMs };
    }
  }

  return null;
}

// 自首條款：確認畫面與實際扣款共用同一份算法
async function surrenderTerms(client: Client, userId: string, guildId: string, bounty: number) {
  const s = cfg().surrender || {};
  const now = Date.now();
  const prof = await theftProfile.getOrCreate(client, userId, guildId);

  // 累犯遞增：短期內重複自首，保釋比例逐次加碼（洗白越來越貴）
  const windowMs = s.repeatWindowMs ?? 86400000;
  const recentSurrenders = (prof.surrender_history || []).filter((t) => now - t < windowMs);
  const repeatCount = recentSurrenders.length;
  const forfeitPct = Math.min(
    (s.bailForfeitPct ?? 0.6) + repeatCount * (s.repeatSurchargePct ?? 0),
    s.maxForfeitPct ?? 1
  );

  // 贓款抽成：吐回歷史累積贓款的一定比例，偷越多、自首越貴
  const disgorge = Math.floor((prof.lifetime_stolen || 0) * (s.stolenDisgorgePct ?? 0));

  // 保釋金上限夾在「退回託管後付得起的額度」內，避免錢包被扣成負值
  const walletBefore = (await getWallet(client, userId, guildId)).balance;
  const bail = Math.min(
    Math.floor(bounty * forfeitPct) + disgorge,
    walletBefore + bounty
  );

  // 錢不夠時保釋金會被夾小，追繳金額不能顯示得比總額還多
  return { now, recentSurrenders, repeatCount, forfeitPct, disgorge: Math.min(disgorge, bail), bail };
}

/** 只試算不扣款，給確認畫面用 */
async function previewSurrender(
  client: Client,
  { guildId, userId }: { guildId: string; userId: string }
) {
  if (!cfg().enabled || !client.wantedListCollection) {
    return { ok: false, reason: "disabled" } as SurrenderDenied;
  }
  const active = await activeWanted(client, userId, guildId);
  const denied = surrenderDenied(active);
  if (denied || !active) return denied ?? ({ ok: false, reason: "not_wanted" } as SurrenderDenied);
  const { bail, disgorge } = await surrenderTerms(client, userId, guildId, active.bounty);
  return { ok: true as const, bounty: active.bounty, bail, disgorge, refunded: active.bounty - bail };
}

async function surrender(
  client: Client,
  {
    guildId,
    userId,
    username,
    member,
  }: {
    guildId: string;
    userId: string;
    username?: string;
    member?: MemberLike;
  }
): Promise<SurrenderResult> {
  const c = cfg();
  if (!c.enabled || !client.wantedListCollection) return { ok: false, reason: "disabled" };

  const active = await activeWanted(client, userId, guildId);

  const denied = surrenderDenied(active);
  if (denied) return denied;

  const locked = await client.wantedListCollection.findOneAndUpdate(
    { userId, guildId, status: "wanted" },
    { $set: { status: "resolving", updated_at: new Date() } },
    { returnDocument: "after" }
  );
  const wanted = locked;
  if (!wanted) return { ok: false, reason: "not_wanted" };

  const { now, recentSurrenders, repeatCount, forfeitPct, disgorge, bail } = await surrenderTerms(
    client, userId, guildId, wanted.bounty
  );

  // 先全額退回託管，再沒收保釋（帳本清楚）
  await grantCoins(client, {
    userId,
    guildId,
    username,
    amount: wanted.bounty,
    source: "bounty_refund",
    member,
    meta: { reason: "surrender", wantedId: wanted.wanted_id },
  });
  if (bail > 0) {
    await grantCoins(client, {
      userId,
      guildId,
      username,
      amount: -bail,
      source: "bail",
      meta: { wantedId: wanted.wanted_id, disgorge, repeatCount },
    });
    // 保釋金 → 進治安基金
    await addToFund(client, guildId, bail);
  }

  await client.wantedListCollection.updateOne(
    { userId, guildId },
    { $set: { status: "surrendered", updated_at: new Date() } }
  );
  await theftProfile.adjustNotoriety(client, userId, guildId, -(c.notoriety?.surrenderLoss ?? 1));

  // 假釋觀察期 + 記錄本次自首（供累犯遞增判定，只留窗內時間戳）
  const paroleMs = c.surrender?.paroleCooldownMs ?? 0;
  const paroleUntil = paroleMs > 0 ? now + paroleMs : 0;
  await client.theftProfilesCollection.updateOne(
    { userId, guildId },
    {
      $set: {
        parole_until: paroleUntil,
        surrender_history: [...recentSurrenders, now],
        updatedAt: new Date(),
      },
    }
  );

  return {
    ok: true as const,
    bail,
    refunded: wanted.bounty - bail,
    bounty: wanted.bounty,
    disgorge,
    forfeitPct,
    repeatCount,
    paroleUntil,
  };
}

// ── 偵探分級 ───────────────────────────────────────────
// 報案可挑不同等級的偵探：越貴查到率越高、遇上壞事件（跑路/被收買/黑吃黑）機率越低、
// 好事件（線人爆料保證破案）機率越高。所有數值 config 驅動，指令選單也由這份清單生成。
function reportTiers(): ReportTier[] {
  return (cfg().report?.tiers || []) as ReportTier[];
}

function resolveTier(tierKey?: string | null): ReportTier {
  // 舊 config 相容欄位（detectiveFee / investigateRate / abscondChance）現在的 JSON 沒有，
  // 但 tiers 空掉時仍要能退回單一偵探，所以這裡放寬成選填。
  const r = cfg().report as typeof theft.report & {
    detectiveFee?: number;
    investigateRate?: number;
    investigateRateStale?: number;
    abscondChance?: number;
  };
  const tiers = reportTiers();
  const chosen =
    (tierKey && tiers.find((t) => t.key === tierKey)) ||
    tiers.find((t) => t.key === r.defaultTier) ||
    tiers[0];
  if (chosen) return chosen;
  // 沒設分級 → 退回單一偵探（相容舊 config）
  return {
    key: "default",
    name: "偵探",
    emoji: "🔎",
    fee: r.detectiveFee ?? 500,
    investigateRate: r.investigateRate ?? 0.7,
    investigateRateStale: r.investigateRateStale ?? 0.2,
    goodEventChance: 0,
    badEventChance: r.abscondChance ?? 0.02,
  };
}

// 依 weight 隨機挑一個 event key；空清單回 null。
function pickWeighted(list: WeightedEntry[] | undefined): string | null {
  const items = (list || []).filter((e) => (e.weight ?? 1) > 0);
  if (!items.length) return null;
  const total = items.reduce((s, e) => s + (e.weight ?? 1), 0);
  let roll = Math.random() * total;
  for (const e of items) {
    roll -= e.weight ?? 1;
    if (roll < 0) return e.key;
  }
  return items[items.length - 1].key;
}

// ── /報案 ─────────────────────────────────────────────
/** 偵查出來的一名兇手（amount 為查到的金額，totalStolen 為窗口內實際被偷總額） */
export interface Culprit {
  actorId: string;
  amount: number;
  count: number;
  totalStolen: number;
}

export type ReportResult =
  | { ok: false; reason: "disabled" }
  | { ok: false; reason: "insufficient"; fee: number; have: number; tier: ReportTier }
  | {
      ok: true;
      kind: "no_case";
      charged: false;
      found: false;
      culprits: Culprit[];
      noCase: true;
      tier: ReportTier;
    }
  // 壞事件：badEvent 是事件 key（arale / crooked / drunk 之外還有交給後續按鈕處理的
  // selfheist / gambler / misid 與各偵探的專屬事件），額外欄位依事件種類擇一帶。
  | {
      ok: true;
      kind: "bad_event";
      charged: true;
      badEvent: string;
      fee: number;
      tier: ReportTier;
      /** badEvent === "arale" */
      araleLoss?: number;
      /** badEvent === "crooked" */
      extraStolen?: number;
      /** badEvent === "drunk" */
      refunded?: number;
    }
  | {
      ok: true;
      kind: "good_event";
      charged: true;
      goodEvent: "fishing";
      fee: number;
      tier: ReportTier;
      stingLeft: number;
    }
  | {
      ok: true;
      kind: "investigated";
      charged: true;
      found: boolean;
      culprits: Culprit[];
      fee: number;
      refunded: boolean;
      totalCases: number;
      tier: ReportTier;
      informant: boolean;
      counterRob: { culpritId: string; amount: number } | null;
      freeReport: boolean;
    };

async function report(
  client: Client,
  {
    guildId,
    userId,
    username,
    tierKey,
  }: { guildId: string; userId: string; username?: string; tierKey?: string | null }
): Promise<ReportResult> {
  const c = cfg();
  if (!c.enabled || !client.theftLogsCollection) return { ok: false, reason: "disabled" };
  const r = c.report || {};
  const tier = resolveTier(tierKey);

  const ep = r.eventParams || {};
  const prof = await theftProfile.getOrCreate(client, userId, guildId);
  const freeReport = !!prof.free_report; // 監守自盜「收編內應」給的免費報案額度
  const fee = freeReport ? 0 : tier.fee ?? 500;
  const wallet = (await getWallet(client, userId, guildId)).balance;
  if (wallet < fee) return { ok: false, reason: "insufficient", fee, have: wallet, tier };

  const nowMs = Date.now();
  const windowMs = (r.windowHours ?? 24) * 3600 * 1000;
  const since = new Date(nowMs - windowMs);
  const events = await client.theftLogsCollection
    .find({ guildId, type: "steal", target_id: userId, success: true, ts: { $gte: since } })
    .sort({ ts: -1 })
    .toArray()
    .catch(() => [] as WithId<TheftLogDoc>[]);

  // 已強制決鬥或已放過的兇手視為已結案，不再列入偵查（同窗口只能處理一次）
  const settled = events.length
    ? await client.theftLogsCollection
        .find({ guildId, type: { $in: ["revenge", "forgive", "bounty"] }, actor_id: userId, ts: { $gte: since } })
        .toArray()
        .catch(() => [] as WithId<TheftLogDoc>[])
    : ([] as WithId<TheftLogDoc>[]);
  const settledSet = new Set(settled.map((e) => e.target_id));
  const openEvents = events.filter((ev) => !settledSet.has(ev.actor_id));

  // 沒有任何（未結）案件可查 → 退費（無事可查不收錢）
  if (!openEvents.length) {
    return {
      ok: true as const,
      kind: "no_case" as const,
      charged: false as const,
      found: false as const,
      culprits: [],
      noCase: true as const,
      tier,
    };
  }

  // 收編的內應這次免費 → 有案可查才用掉免費額度
  if (freeReport) {
    await client.theftProfilesCollection.updateOne(
      { userId, guildId },
      { $set: { free_report: false, updatedAt: new Date() } }
    );
  }
  // 收委託費
  if (fee > 0) {
    await grantCoins(client, {
      userId,
      guildId,
      username,
      amount: -fee,
      source: "detective_fee",
      meta: { tier: tier.key },
    });
  }

  const eventsCfg = r.events || {};

  // 收編的內應忠心耿耿，不會出包（跳過專屬 / 一般壞事件），直接查案。
  if (!freeReport) {
    // 專屬特殊事件（各偵探獨立擲骰、優先於一般壞事件）：
    //   王牌偵探極小機率「變身阿拉蕾」抄棒子捅你，除委託費外再捲走固定一筆。
    for (const sp of tier.specialEvents || []) {
      if (Math.random() >= (sp.chance ?? 0)) continue;
      if (sp.key === "arale") {
        const w2 = (await getWallet(client, userId, guildId)).balance;
        const loss = Math.min(sp.loss ?? 0, w2);
        if (loss > 0) {
          await grantCoins(client, {
            userId,
            guildId,
            username,
            amount: -loss,
            source: "detective_arale",
            meta: { tier: tier.key },
          });
        }
        return {
          ok: true as const,
          kind: "bad_event" as const,
          charged: true as const,
          badEvent: "arale" as const,
          fee,
          araleLoss: loss,
          tier,
        };
      }
      // 其餘專屬壞事件（如王牌偵探也會捲款跑路）走一般壞事件呈現與後續選擇
      return { ok: true as const, kind: "bad_event" as const, charged: true as const, badEvent: sp.key, fee, tier };
    }

    // 壞事件（互斥、優先於調查）：越菜的偵探越常出包。
    if (Math.random() < (tier.badEventChance ?? 0)) {
          const bad = pickWeighted(eventsCfg.bad) || "abscond";
      if (bad === "crooked") {
        const w2 = (await getWallet(client, userId, guildId)).balance;
        const extra = Math.min(
          Math.floor(w2 * (r.crookedStealPct ?? 0.1)),
          r.crookedStealMax ?? 2000,
          w2
        );
        if (extra > 0) {
          await grantCoins(client, {
            userId,
            guildId,
            username,
            amount: -extra,
            source: "detective_crooked",
            meta: { tier: tier.key },
          });
        }
        return {
          ok: true as const,
          kind: "bad_event" as const,
          charged: true as const,
          badEvent: "crooked" as const,
          fee,
          extraStolen: extra,
          tier,
        };
      }
      // 偵探喝掛：醉倒沒查成，但良心發現退你一部分委託費（無後續選擇）
      if (bad === "drunk") {
        const refund = Math.floor(fee * (ep.drunkRefundPct ?? 0.5));
        if (refund > 0) {
          await grantCoins(client, {
            userId,
            guildId,
            username,
            amount: refund,
            source: "detective_reward",
            meta: { event: "drunk", tier: tier.key },
          });
        }
        return {
          ok: true as const,
          kind: "bad_event" as const,
          charged: true as const,
          badEvent: "drunk" as const,
          fee,
          refunded: refund,
          tier,
        };
      }
      // selfheist 監守自盜 / gambler 賭徒偵探 / misid 抓錯人 → 交由後續按鈕選擇處理
      return { ok: true as const, kind: "bad_event" as const, charged: true as const, badEvent: bad, fee, tier };
    }
  }

  // 好事件：線人爆料 / 黑吃黑反殺 → 保證破案；釣魚執法 → 幫你設陷阱。
  const goodEvent =
    Math.random() < (tier.goodEventChance ?? 0) ? pickWeighted(eventsCfg.good) : null;

  // 釣魚執法：偵探沒揪出兇手，但幫你在錢包設下陷阱 → 下一個偷你的人必定失風被通緝
  if (goodEvent === "fishing") {
    const upd = await client.theftProfilesCollection.findOneAndUpdate(
      { userId, guildId },
      { $inc: { sting_count: 1 }, $set: { updatedAt: new Date() } },
      { returnDocument: "after" }
    );
    const stingLeft = upd?.sting_count ?? 1;
    return {
      ok: true as const,
      kind: "good_event" as const,
      charged: true as const,
      goodEvent: "fishing" as const,
      fee,
      tier,
      stingLeft,
    };
  }

  // 線索隨時間變冷：越久前的竊案越難查，接近窗口邊緣時查到率降到 investigateRateStale
  // 該兇手在窗口內偷你的總額（不受偵查 RNG 影響）→ 懸賞金基準，與 placeBounty 實扣同源
  const fullByActor = new Map<string, number>();
  for (const ev of openEvents) {
    fullByActor.set(ev.actor_id, (fullByActor.get(ev.actor_id) || 0) + (ev.amount || 0));
  }

  const investigateRate = tier.investigateRate ?? 0.7;
  const investigateRateStale = tier.investigateRateStale ?? investigateRate;
  const byActor = new Map<string, { actorId: string; amount: number; count: number }>();
  for (const ev of openEvents) {
    const ageFrac = clamp((nowMs - new Date(ev.ts).getTime()) / windowMs, 0, 1);
    const rate = investigateRate + (investigateRateStale - investigateRate) * ageFrac;
    if (Math.random() >= rate) continue; // 這筆查不出來（時間太久線索也可能斷）
    const cur = byActor.get(ev.actor_id) || { actorId: ev.actor_id, amount: 0, count: 0 };
    cur.amount += ev.amount || 0;
    cur.count += 1;
    byActor.set(ev.actor_id, cur);
  }

  // 線人爆料 / 黑吃黑反殺：把窗口內偷最多的主嫌強制納入（即使上面 RNG 沒查到他）
  let informant = false;
  let counterRob: { culpritId: string; amount: number } | null = null;
  if (goodEvent === "informant" || goodEvent === "counterrob") {
    let topId: string | null = null;
    let topAmt = -1;
    for (const [aid, amt] of fullByActor) {
      if (amt > topAmt) {
        topAmt = amt;
        topId = aid;
      }
    }
    if (topId) {
      if (!byActor.has(topId)) {
        let amount = 0;
        let count = 0;
        for (const ev of openEvents) {
          if (ev.actor_id === topId) {
            amount += ev.amount || 0;
            count += 1;
          }
        }
        byActor.set(topId, { actorId: topId, amount, count });
      }
      if (goodEvent === "informant") informant = true;
      // 黑吃黑反殺：偵探順手從主嫌錢包搶一筆賠給你
      if (goodEvent === "counterrob") {
        const cWallet = (await getWallet(client, topId, guildId)).balance;
        const amt = Math.min(
          Math.floor(cWallet * (ep.counterRobPct ?? 0.15)),
          ep.counterRobMax ?? 2500,
          cWallet
        );
        if (amt > 0) {
          await grantCoins(client, {
            userId: topId,
            guildId,
            amount: -amt,
            source: "detective_counterrob",
            meta: { victimId: userId },
          });
          await grantCoins(client, {
            userId,
            guildId,
            username,
            amount: amt,
            source: "detective_reward",
            meta: { event: "counterrob", culpritId: topId },
          });
        }
        counterRob = { culpritId: topId, amount: amt };
      }
    }
  }

  const culprits = [...byActor.values()]
    .map((c) => ({ ...c, totalStolen: fullByActor.get(c.actorId) || c.amount }))
    .sort((a, b) => b.amount - a.amount);

  let refunded = false;
  if (!culprits.length && r.refundOnMiss) {
    await grantCoins(client, {
      userId,
      guildId,
      username,
      amount: fee,
      source: "bounty_refund",
      meta: { reason: "detective_miss_refund" },
    });
    refunded = true;
  }

  return {
    ok: true as const,
    kind: "investigated" as const,
    charged: true as const,
    found: culprits.length > 0,
    culprits,
    fee,
    refunded,
    totalCases: openEvents.length,
    tier,
    informant,
    counterRob,
    freeReport,
  };
}

// ── 報案壞事件後「試圖逮捕偵探」：50% 討回全部損失，失敗被反咬多搶一筆 ──
export type CatchResult =
  | { ok: false; reason: "disabled" }
  | { ok: true; win: true; recovered: number }
  | { ok: true; win: false; penalty: number };

async function catchDetective(
  client: Client,
  {
    guildId,
    userId,
    username,
    recoverable,
  }: { guildId: string; userId: string; username?: string; recoverable: number }
): Promise<CatchResult> {
  const c = cfg();
  if (!c.enabled || !client.theftLogsCollection) return { ok: false, reason: "disabled" };
  const cc = c.report?.catch;

  if (Math.random() < (cc.winRate ?? 0.5)) {
    const recovered = Math.max(0, Math.floor(recoverable || 0));
    if (recovered > 0) {
      await grantCoins(client, {
        userId,
        guildId,
        username,
        amount: recovered,
        source: "detective_catch_win",
        meta: {},
      });
    }
    return { ok: true as const, win: true as const, recovered };
  }

  const wallet = (await getWallet(client, userId, guildId)).balance;
  const penalty = Math.min(
    Math.max(Math.floor(wallet * (cc.losePenaltyPct ?? 0.12)), cc.losePenaltyMin ?? 0),
    cc.losePenaltyMax ?? Infinity,
    wallet
  );
  if (penalty > 0) {
    await grantCoins(client, {
      userId,
      guildId,
      username,
      amount: -penalty,
      source: "detective_catch_lose",
      meta: {},
    });
  }
  return { ok: true as const, win: false as const, penalty };
}

// 反擊失敗時被反咬多搶的金額（與 catchDetective 同一套 catch 參數）
async function catchPenalty(client: Client, userId: string, guildId: string): Promise<number> {
  const cc = cfg().report?.catch;
  const wallet = (await getWallet(client, userId, guildId)).balance;
  return Math.min(
    Math.max(Math.floor(wallet * (cc.losePenaltyPct ?? 0.12)), cc.losePenaltyMin ?? 0),
    cc.losePenaltyMax ?? Infinity,
    wallet
  );
}

// ── 監守自盜「報警抓他」：50% 討回委託費 + 獎金，失敗被反咬 ──
export type SelfHeistResult =
  | { ok: false; reason: "disabled" }
  | { ok: true; win: true; recovered: number; bonus: number }
  | { ok: true; win: false; penalty: number };

async function selfHeistReport(
  client: Client,
  {
    guildId,
    userId,
    username,
    fee,
  }: { guildId: string; userId: string; username?: string; fee: number }
): Promise<SelfHeistResult> {
  const c = cfg();
  if (!c.enabled) return { ok: false, reason: "disabled" };
  const cc = c.report?.catch;
  const ep = c.report?.eventParams;
  if (Math.random() < (cc.winRate ?? 0.5)) {
    const bonus = Math.max(0, Math.floor(ep.selfHeistBonus ?? 0));
    const recovered = Math.max(0, Math.floor(fee || 0)) + bonus;
    if (recovered > 0) {
      await grantCoins(client, {
        userId,
        guildId,
        username,
        amount: recovered,
        source: "detective_reward",
        meta: { event: "selfheist" },
      });
    }
    return { ok: true as const, win: true as const, recovered, bonus };
  }
  const penalty = await catchPenalty(client, userId, guildId);
  if (penalty > 0) {
    await grantCoins(client, {
      userId,
      guildId,
      username,
      amount: -penalty,
      source: "detective_penalty",
      meta: { event: "selfheist" },
    });
  }
  return { ok: true as const, win: false as const, penalty };
}

// ── 監守自盜「收編當內應」：下次報案免費 ──
async function recruitInsider(
  client: Client,
  { guildId, userId }: { guildId: string; userId: string }
): Promise<{ ok: false; reason: "disabled" } | { ok: true }> {
  const c = cfg();
  if (!c.enabled || !client.theftProfilesCollection) return { ok: false, reason: "disabled" };
  await client.theftProfilesCollection.updateOne(
    { userId, guildId },
    { $set: { free_report: true, updatedAt: new Date() } },
    { upsert: true }
  );
  return { ok: true };
}

// ── 賭徒偵探「跟他賭」：50% 委託費雙倍退還，失敗全沒 ──
export type GambleResult =
  | { ok: false; reason: "disabled" }
  | { ok: true; win: boolean; payout: number };

async function gambleBet(
  client: Client,
  {
    guildId,
    userId,
    username,
    fee,
  }: { guildId: string; userId: string; username?: string; fee: number }
): Promise<GambleResult> {
  const c = cfg();
  if (!c.enabled) return { ok: false, reason: "disabled" };
  const cc = c.report?.catch;
  if (Math.random() < (cc.winRate ?? 0.5)) {
    const payout = Math.max(0, Math.floor(fee || 0)) * 2;
    if (payout > 0) {
      await grantCoins(client, {
        userId,
        guildId,
        username,
        amount: payout,
        source: "detective_reward",
        meta: { event: "gambler" },
      });
    }
    return { ok: true, win: true, payout };
  }
  return { ok: true, win: false, payout: 0 };
}

// ── 賭徒偵探「不賭」：偵探摸魚沒查，退回委託費 ──
async function gambleSkip(
  client: Client,
  {
    guildId,
    userId,
    username,
    fee,
  }: { guildId: string; userId: string; username?: string; fee: number }
): Promise<{ ok: false; reason: "disabled" } | { ok: true; refunded: number }> {
  const c = cfg();
  if (!c.enabled) return { ok: false, reason: "disabled" };
  const refunded = Math.max(0, Math.floor(fee || 0));
  if (refunded > 0) {
    await grantCoins(client, {
      userId,
      guildId,
      username,
      amount: refunded,
      source: "detective_reward",
      meta: { event: "gambler_skip" },
    });
  }
  return { ok: true, refunded };
}

// ── 抓錯人：將錯就錯付錢辦人（白花錢）/ 道歉放人（付名譽費）──
async function misidAct(
  client: Client,
  {
    guildId,
    userId,
    username,
    fee,
    kind,
  }: { guildId: string; userId: string; username?: string; fee: number; kind: string }
): Promise<{ ok: false; reason: "disabled" } | { ok: true; kind: string; cost: number }> {
  const c = cfg();
  if (!c.enabled) return { ok: false, reason: "disabled" };
  const ep = c.report?.eventParams;
  const mul = kind === "frame" ? ep.misidFrameMul ?? 1 : ep.misidApologyMul ?? 0.3;
  const wallet = (await getWallet(client, userId, guildId)).balance;
  const cost = Math.min(Math.floor((fee || 0) * mul), wallet);
  if (cost > 0) {
    await grantCoins(client, {
      userId,
      guildId,
      username,
      amount: -cost,
      source: "detective_penalty",
      meta: { event: "misid", kind },
    });
  }
  return { ok: true, kind, cost };
}

// ── 報案後的強制決鬥：贏了從兇手錢包討回被偷金額的一半 ──
export type RevengeResult =
  | { ok: false; reason: "disabled" | "self" | "already_done" | "no_case" }
  | { ok: true; win: false; victimAtk: number; culpritAtk: number }
  | { ok: true; win: true; recover: number; stolen: number; victimAtk: number; culpritAtk: number };

async function revengeDuel(
  client: Client,
  {
    guildId,
    victimId,
    victimName,
    culpritId,
    member,
  }: {
    guildId: string;
    victimId: string;
    victimName?: string;
    culpritId: string;
    member?: MemberLike;
  }
): Promise<RevengeResult> {
  const c = cfg();
  if (!c.enabled || !client.theftLogsCollection) return { ok: false, reason: "disabled" };
  if (victimId === culpritId) return { ok: false, reason: "self" };
  const rv = c.revenge;
  const since = new Date(Date.now() - (c.report?.windowHours ?? 24) * 3600 * 1000);

  // 只能決鬥一次：同一窗口內對同一兇手已討過帳
  const already = await client.theftLogsCollection
    .findOne({ guildId, type: "revenge", actor_id: victimId, target_id: culpritId, ts: { $gte: since } })
    .catch(() => null);
  if (already) return { ok: false, reason: "already_done" };

  // 該兇手在窗口內偷走你的總額
  const events = await client.theftLogsCollection
    .find({ guildId, type: "steal", actor_id: culpritId, target_id: victimId, success: true, ts: { $gte: since } })
    .toArray()
    .catch(() => [] as WithId<TheftLogDoc>[]);
  const stolen = events.reduce((sum, e) => sum + (e.amount || 0), 0);
  if (stolen <= 0) return { ok: false, reason: "no_case" };

  // 判定：攻擊力 + 隨機（比照追捕計分）
  const [victimAtk, culpritAtk] = await Promise.all([
    buffResolver.getEffectiveAtk(client, victimId, guildId).catch(() => 0),
    buffResolver.getEffectiveAtk(client, culpritId, guildId).catch(() => 0),
  ]);
  const rate = clamp(
    (rv.baseRate ?? 0.5) + (victimAtk - culpritAtk) * (rv.atkDiffScale ?? 0.003),
    rv.minRate ?? 0.2,
    rv.maxRate ?? 0.8
  );
  const win = Math.random() < rate;

  // 成敗都記一筆，確保只能決鬥一次
  await logEvent(client, { guildId, type: "revenge", actor_id: victimId, target_id: culpritId, success: win, amount: 0 });

  if (!win) return { ok: true as const, win: false as const, victimAtk, culpritAtk };

  // 贏 → 從兇手錢包討回一半（上限為兇手現有錢包）
  const wantRecover = Math.floor(stolen * (rv.recoverPct ?? 0.5));
  const culpritWallet = (await getWallet(client, culpritId, guildId)).balance;
  const recover = Math.max(0, Math.min(wantRecover, culpritWallet));
  if (recover > 0) {
    const debit = await grantCoins(client, {
      userId: culpritId,
      guildId,
      amount: -recover,
      source: "revenge_pay",
      meta: { victimId },
    });
    if (debit) {
      await grantCoins(client, {
        userId: victimId,
        guildId,
        username: victimName,
        amount: recover,
        source: "revenge_win",
        member,
        meta: { culpritId },
      });
    }
  }
  return { ok: true as const, win: true as const, recover, stolen, victimAtk, culpritAtk };
}

// ── 報案後選擇放過兇手：一筆勾銷，之後報案不再列出他 ──
async function forgiveCulprit(
  client: Client,
  { guildId, victimId, culpritId }: { guildId: string; victimId: string; culpritId: string }
): Promise<{ ok: false; reason: "disabled" | "self" | "already_done" | "no_case" } | { ok: true }> {
  const c = cfg();
  if (!c.enabled || !client.theftLogsCollection) return { ok: false, reason: "disabled" };
  if (victimId === culpritId) return { ok: false, reason: "self" };
  const since = new Date(Date.now() - (c.report?.windowHours ?? 24) * 3600 * 1000);

  // 已強制決鬥或已放過 → 這筆帳早就結清了
  const already = await client.theftLogsCollection
    .findOne({
      guildId,
      type: { $in: ["revenge", "forgive"] },
      actor_id: victimId,
      target_id: culpritId,
      ts: { $gte: since },
    })
    .catch(() => null);
  if (already) return { ok: false, reason: "already_done" };

  // 該兇手在窗口內確實偷過你才有帳可勾銷
  const stole = await client.theftLogsCollection
    .findOne({ guildId, type: "steal", actor_id: culpritId, target_id: victimId, success: true, ts: { $gte: since } })
    .catch(() => null);
  if (!stole) return { ok: false, reason: "no_case" };

  await logEvent(client, { guildId, type: "forgive", actor_id: victimId, target_id: culpritId, success: true, amount: 0 });

  return { ok: true };
}

// 懸賞金 = 被偷總額 × 比例，夾最低值。/報案 按鈕標示與 placeBounty 實扣共用這一份，保證一致。
function bountyPlaceAmount(stolen: number): number {
  const r = cfg().report;
  return Math.max(Math.floor((stolen || 0) * (r.bountyPlacePct ?? 0.5)), r.bountyPlaceMin ?? 0);
}

// ── 報案後「懸賞通緝」：報案人出錢把成功偷他的兇手掛上通緝榜 ──
// 賞金由報案人託管：被抓→獵人領走 + 贖罪金補償報案人；逃掉/到期→賞金進治安基金（不退兇手也不退報案人）。
// 被懸賞者不能自首（見 surrender 的 funded_by 檢查），只能被追捕或撐到時效。
export type PlaceBountyResult =
  | { ok: false; reason: "disabled" | "self" | "already_done" | "no_case" | "already_wanted" }
  | { ok: false; reason: "insufficient"; need: number; have: number }
  | { ok: true; bounty: number; expiresAt: number; culpritId: string };

async function placeBounty(
  client: Client,
  {
    guildId,
    victimId,
    victimName,
    culpritId,
    culpritName,
  }: {
    guildId: string;
    victimId: string;
    victimName?: string;
    culpritId: string;
    culpritName?: string | null;
  }
): Promise<PlaceBountyResult> {
  const c = cfg();
  if (!c.enabled || !client.wantedListCollection || !client.theftLogsCollection) {
    return { ok: false, reason: "disabled" };
  }
  if (victimId === culpritId) return { ok: false, reason: "self" };
  const r = c.report || {};
  const since = new Date(Date.now() - (r.windowHours ?? 24) * 3600 * 1000);

  // 同一窗口對同一兇手只能處理一次（決鬥 / 放過 / 懸賞 三選一）
  const already = await client.theftLogsCollection
    .findOne({
      guildId,
      type: { $in: ["revenge", "forgive", "bounty"] },
      actor_id: victimId,
      target_id: culpritId,
      ts: { $gte: since },
    })
    .catch(() => null);
  if (already) return { ok: false, reason: "already_done" };

  // 該兇手在窗口內成功偷你的總額 → 懸賞金依此比例計（與 /報案 按鈕標示同源）
  const events = await client.theftLogsCollection
    .find({ guildId, type: "steal", actor_id: culpritId, target_id: victimId, success: true, ts: { $gte: since } })
    .toArray()
    .catch(() => [] as WithId<TheftLogDoc>[]);
  const stolen = events.reduce((sum, e) => sum + (e.amount || 0), 0);
  if (stolen <= 0) return { ok: false, reason: "no_case" };

  // 兇手已在逃 / 通緝中 → 不能再掛（他已經在榜上了）
  const ongoing = await client.wantedListCollection
    .findOne({ userId: culpritId, guildId, status: { $in: ["wanted", "fleeing", "resolving"] } })
    .catch(() => null);
  if (ongoing) return { ok: false, reason: "already_wanted" };

  // 報案人付得起懸賞金（被偷總額 × 比例，夾最低值）
  const bounty = bountyPlaceAmount(stolen);
  const wallet = (await getWallet(client, victimId, guildId)).balance;
  if (wallet < bounty) return { ok: false, reason: "insufficient", need: bounty, have: wallet };

  const debit = await grantCoins(client, {
    userId: victimId,
    guildId,
    username: victimName,
    amount: -bounty,
    source: "bounty_place_escrow",
    meta: { culpritId },
  });
  if (!debit) return { ok: false, reason: "insufficient", need: bounty, have: wallet };

  const b = c.bounty || {};
  const culpritProf = await theftProfile.getOrCreate(client, culpritId, guildId);
  const wantedTtlMs = (b.wantedTtlHours ?? 48) * 3600 * 1000;
  const expiresAt = Date.now() + wantedTtlMs;

  await client.wantedListCollection.updateOne(
    { userId: culpritId, guildId },
    {
      $set: {
        wanted_id: crypto.randomUUID(),
        userId: culpritId,
        guildId,
        username: culpritName || null,
        status: "wanted",
        bounty,
        funded_by: victimId,
        reason_target_id: victimId,
        notoriety_at: culpritProf.notoriety_effective || 0,
        wanted_at: new Date(),
        created_at: new Date(),
        expires_at: new Date(expiresAt),
        hunt_cooldown_until: 0,
        escaped_hunters: [],
        escape_count: 0,
        updated_at: new Date(),
      },
      $unset: { flee: "", caught_by: "", caught_at: "" },
    },
    { upsert: true }
  );

  await logEvent(client, {
    guildId,
    type: "bounty",
    actor_id: victimId,
    target_id: culpritId,
    success: true,
    amount: bounty,
  });

  return { ok: true as const, bounty, expiresAt, culpritId };
}

// ── 失風追逃：章節式逃跑小遊戲 ───────────────────────
// 偷竊失手不會立刻上通緝榜，而是先進入「逃亡」：逐關選路線甩開追捕。
// 躲到終點 → 清白脫身（從未被通緝、不扣賞金）；被逮 / 逾時未逃成 → 才上通緝榜、凍結賞金。
type FleeCfg = typeof theft.escapeRun;

function fleeCfg(): FleeCfg {
  return cfg().escapeRun;
}

function fleeRoutes(e: FleeCfg): FleeRoute[] {
  return Array.isArray(e.routes) && e.routes.length ? (e.routes as FleeRoute[]) : [];
}

// 該關某路線的被逮率：熱度隨已逃距離上升，再乘路線風險係數。
function stepCatchRate(e: FleeCfg, distance: number, route: FleeRoute): number {
  const heat = Math.min(
    (e.baseCatchRate ?? 0.2) + distance * (e.catchRatePerDistance ?? 0.1),
    e.catchRateMax ?? 0.85
  );
  return clamp(heat * (route.riskMul ?? 1), 0.02, e.catchRateMax ?? 0.85);
}

// 把某關各路線的即時風險組成回傳給 view（含被逮率、前進格數）。
function fleeStageInfo(e: FleeCfg, distance: number): FleeStage {
  const clear = e.distanceToClear ?? 4;
  return {
    distance,
    distanceToClear: clear,
    routes: fleeRoutes(e).map((r) => ({
      key: r.key,
      emoji: r.emoji,
      name: r.name,
      advance: r.advance ?? 1,
      catchRate: stepCatchRate(e, distance, r),
    })),
  };
}

// 把逃亡失敗者正式送上通緝榜：託管賞金、狀態轉 wanted、時效由此刻起算。
// 回傳 { bounty, expiresAt, username }；若已無 fleeing 局可轉（競態 / 已結算）回 null。
async function becomeWanted(
  client: Client,
  {
    userId,
    guildId,
    username,
    token,
  }: { userId: string; guildId: string; username?: string | null; token?: string }
): Promise<{ bounty: number; expiresAt: number; username?: string | null } | null> {
  const b = cfg().bounty;
  const doc = await client.wantedListCollection.findOneAndUpdate(
    { userId, guildId, status: "fleeing", ...(token ? { "flee.token": token } : {}) },
    { $set: { status: "resolving" as const, updated_at: new Date() } },
    { returnDocument: "after" }
  );
  if (!doc) return null;

  const wallet = (await getWallet(client, userId, guildId)).balance;
  const escrowAmount = Math.max(0, Math.min(doc.bounty || 0, wallet));
  if (escrowAmount > 0) {
    await grantCoins(client, {
      userId,
      guildId,
      username: username || doc.username || undefined,
      amount: -escrowAmount,
      source: "bounty_escrow",
      meta: { targetId: doc.reason_target_id },
    }).catch(() => {});
  }
  const expiresAt = Date.now() + (b.wantedTtlHours ?? 48) * 3600 * 1000;
  await client.wantedListCollection.updateOne(
    { userId, guildId, status: "resolving" },
    {
      $set: {
        status: "wanted" as const,
        bounty: escrowAmount,
        wanted_at: new Date(),
        expires_at: new Date(expiresAt),
        hunt_cooldown_until: 0,
        escaped_hunters: [],
        escape_count: 0,
        updated_at: new Date(),
      },
      $unset: { flee: "" },
    }
  );
  return { bounty: escrowAmount, expiresAt, username: doc.username };
}

// 逃亡的一關：選路線 → 擲判定。前進 / 清白脫身 / 被逮上榜。token compare-and-set 防重複結算。
export type FleeStepResult =
  | { ok: false; reason: "stale" }
  | {
      ok: true;
      outcome: "caught";
      route: FleeRoute;
      distance: number;
      bounty: number;
      expiresAt: number;
    }
  | { ok: true; outcome: "escaped"; route: FleeRoute; distance: number; bounty: number }
  | {
      ok: true;
      outcome: "advance";
      route: FleeRoute;
      token: string;
      bounty: number;
      stage: FleeStage;
    };

async function fleeStep(
  client: Client,
  {
    guildId,
    userId,
    username,
    token,
    routeKey,
  }: { guildId: string; userId: string; username?: string; token: string; routeKey: string }
): Promise<FleeStepResult> {
  const e = fleeCfg();
  const route = fleeRoutes(e).find((r) => r.key === routeKey);
  if (!route) return { ok: false, reason: "stale" };

  const doc = await client.wantedListCollection
    .findOne({ userId, guildId, status: "fleeing" })
    .catch(() => null);
  if (!doc || doc.flee?.token !== token) return { ok: false, reason: "stale" };

  const distance = doc.flee?.distance ?? 0;
  const bounty = doc.bounty;
  const clear = e.distanceToClear ?? 4;
  const caught = Math.random() < stepCatchRate(e, distance, route);

  if (caught) {
    const w = await becomeWanted(client, { userId, guildId, username, token });
    if (!w) return { ok: false, reason: "stale" };
    await logEvent(client, { guildId, type: "flee", actor_id: userId, success: false, amount: w.bounty });
    return {
      ok: true as const,
      outcome: "caught" as const,
      route,
      distance,
      bounty: w.bounty,
      expiresAt: w.expiresAt,
    };
  }

  const nextDistance = distance + (route.advance ?? 1);

  if (nextDistance >= clear) {
    // 清白脫身：從未託管、無需退款；狀態轉 escaped（不上榜、不驚動任何人）
    const res = await client.wantedListCollection.findOneAndUpdate(
      { userId, guildId, status: "fleeing", "flee.token": token },
      { $set: { status: "escaped" as const, updated_at: new Date() }, $unset: { flee: "" } }
    );
    if (!res) return { ok: false, reason: "stale" };
    await logEvent(client, { guildId, type: "flee", actor_id: userId, success: true, amount: 0 });
    return {
      ok: true as const,
      outcome: "escaped" as const,
      route,
      distance: nextDistance,
      bounty,
    };
  }

  const nextToken = crypto.randomUUID();
  const res = await client.wantedListCollection.findOneAndUpdate(
    { userId, guildId, status: "fleeing", "flee.token": token },
    {
      $set: {
        "flee.distance": nextDistance,
        "flee.token": nextToken,
        "flee.expires_at": new Date(Date.now() + (e.runExpiresMs ?? 600000)),
        updated_at: new Date(),
      },
    }
  );
  if (!res) return { ok: false, reason: "stale" };
  return {
    ok: true as const,
    outcome: "advance" as const,
    route,
    token: nextToken,
    bounty,
    stage: fleeStageInfo(e, nextDistance),
  };
}

// cron：逾時未逃成的逃亡 → 送上通緝榜（放著不玩＝視同沒逃掉）。回傳新上榜清單供公告。
async function sweepFleeingTimeouts(
  client: Client
): Promise<{ userId: string; guildId: string; bounty: number; expiresAt: number }[]> {
  if (!client.wantedListCollection) return [];
  const now = new Date();
  const stale = await client.wantedListCollection
    .find({ status: "fleeing", "flee.expires_at": { $lte: now } })
    .toArray()
    .catch(() => [] as WithId<WantedDoc>[]);
  const listed: { userId: string; guildId: string; bounty: number; expiresAt: number }[] = [];
  for (const doc of stale) {
    const w = await becomeWanted(client, {
      userId: doc.userId,
      guildId: doc.guildId,
      username: doc.username,
    }).catch(() => null);
    if (w) {
      await logEvent(client, {
        guildId: doc.guildId,
        type: "flee",
        actor_id: doc.userId,
        success: false,
        amount: w.bounty,
      }).catch(() => {});
      listed.push({ userId: doc.userId, guildId: doc.guildId, bounty: w.bounty, expiresAt: w.expiresAt });
    }
  }
  return listed;
}

/** 通緝榜的一列：DB 文件 + 當下錢包餘額（wallet 不存 DB） */
export type WantedRow = WithId<WantedDoc> & { wallet: number };

async function listWanted(client: Client, guildId: string): Promise<WantedRow[]> {
  if (!client.wantedListCollection) return [];
  const docs = await client.wantedListCollection
    .find({ guildId, status: "wanted" })
    .sort({ bounty: -1 })
    .limit(25)
    .toArray()
    .catch(() => [] as WithId<WantedDoc>[]);
  const rows = docs as WantedRow[];
  for (const row of rows) {
    row.wallet = (await getWallet(client, row.userId, guildId)).balance;
  }
  return rows;
}

// ── cron：通緝時效到期 → 退回託管賞金、惡名 −1 ──────────
async function expireWanted(client: Client, wanted: WantedDoc): Promise<boolean> {
  const locked = await client.wantedListCollection.findOneAndUpdate(
    { userId: wanted.userId, guildId: wanted.guildId, status: "wanted" },
    { $set: { status: "resolving" as const, updated_at: new Date() } },
    { returnDocument: "after" }
  );
  if (!locked) return false;

  await releaseEscrowedBounty(client, wanted, "wanted_expired");
  await client.wantedListCollection.updateOne(
    { userId: wanted.userId, guildId: wanted.guildId },
    { $set: { status: "expired", updated_at: new Date() } }
  );
  await theftProfile
    .adjustNotoriety(client, wanted.userId, wanted.guildId, -(cfg().notoriety?.expireLoss ?? 1))
    .catch(() => {});
  return true;
}

export {
  steal,
  huntWanted,
  surrender,
  previewSurrender,
  report,
  reportTiers,
  catchDetective,
  selfHeistReport,
  recruitInsider,
  gambleBet,
  gambleSkip,
  misidAct,
  revengeDuel,
  forgiveCulprit,
  placeBounty,
  bountyPlaceAmount,
  fleeStep,
  becomeWanted,
  sweepFleeingTimeouts,
  listWanted,
  activeWanted,
  expireWanted,
  getWallet,
  getFund,
  payoutWeeklyFund,
};
