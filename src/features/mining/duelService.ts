import "colors";
import crypto from "crypto";
import { DateTime } from "luxon";
import type { Client } from "discord.js";
import type { Filter, WithId } from "mongodb";
import { dungeon } from "../../config";
import { getOrCreate } from "./miningProfile";
import * as buffResolver from "../buff/buffResolver";
import grantCoins = require("../economy/grantCoins");
import type { MiningProfile, DuelGame } from "../../types/db";
import type { MemberLike } from "../../utils/memberRoles";
import type { EquipDef } from "./equipDurability";

// dungeon.json 沒有 top-level 的 timezone（只有 swordBreaker.timezone），
// 所以轉換前的 `dungeon?.timezone || "Asia/Taipei"` 一直都是走 fallback。
const TZ = "Asia/Taipei";

interface DuelBattleConfig {
  hp?: number;
  maxRounds?: number;
  baseDamage?: number;
  atkScale?: number;
  variance?: number;
  baseCritChance?: number;
  critMult?: number;
  defScale?: number;
  dodgeChance?: number;
  moves?: string[];
}

interface DuelConfig {
  enabled?: boolean;
  minBet?: number;
  maxBet?: number;
  dailyLimit?: number;
  samePairCooldownMs?: number;
  acceptWindowMs?: number;
  systemRakePct?: number;
  battle?: DuelBattleConfig;
}

function cfg(): DuelConfig {
  return dungeon.duel || {};
}

export interface CombatStats {
  atk: number;
  def: number;
  critRate: number;
  weaponName: string;
  weaponEmoji: string;
}

/** 決鬥用的武器定義：除了耐久以外還要 def / critRate / 顯示用名稱 */
interface DuelWeaponDef extends EquipDef {
  def?: number;
  critRate?: number;
  name?: string;
  emoji?: string;
}

// 從 profile 取得決鬥用的戰鬥數值：攻擊力（含食物 buff）＋ 武器防禦 / 爆擊率。
function combatStats(profile: MiningProfile): CombatStats {
  const weapons = (dungeon.weapons || {}) as Record<string, DuelWeaponDef>;
  const w: DuelWeaponDef = (profile?.weapon ? weapons[profile.weapon] : undefined) || weapons.fist || {};
  return {
    atk: buffResolver.atkFromProfile(profile),
    def: w.def || 0,
    critRate: w.critRate || 0,
    weaponName: w.name || "赤手空拳",
    weaponEmoji: w.emoji || "👊",
  };
}

export type DuelChar = CombatStats & { name: string; hpMax: number };

interface AttackResult {
  dmg: number;
  event: "dodge" | "crit" | null;
}

// 單次攻擊擲骰：基礎傷害 + 攻擊力縮放，套上隨機浮動、閃避、會心、扣防禦。
function attackRoll(
  attacker: DuelChar,
  defender: DuelChar,
  b: DuelBattleConfig,
): AttackResult {
  if (Math.random() < (b.dodgeChance ?? 0.1)) {
    return { dmg: 0, event: "dodge" };
  }
  const base = (b.baseDamage ?? 30) + attacker.atk * (b.atkScale ?? 0.35);
  const v = b.variance ?? 0.4;
  let dmg = base * (1 + (Math.random() * 2 - 1) * v);
  let event: AttackResult["event"] = null;
  const critChance = (b.baseCritChance ?? 0.08) + (attacker.critRate ?? 0);
  if (Math.random() < critChance) {
    dmg *= b.critMult ?? 1.8;
    event = "crit";
  }
  dmg = Math.max(1, dmg - (defender.def ?? 0) * (b.defScale ?? 0.5));
  return { dmg: Math.round(dmg), event };
}

function pickMove(b: DuelBattleConfig): string {
  const moves = b.moves || [];
  return moves.length ? moves[Math.floor(Math.random() * moves.length)] : "一擊";
}

export interface DuelRound {
  r: number;
  cHit: AttackResult & { move: string };
  oHit: AttackResult & { move: string };
  hpC: number;
  hpO: number;
}

export interface DuelBattle {
  rounds: DuelRound[];
  hpC: number;
  hpO: number;
  dmgByC: number;
  dmgByO: number;
  ko: boolean;
  challengerWins: boolean;
  mutualKO: boolean;
  hpC0: number;
  hpO0: number;
}

// 多回合對戰模擬：雙方同時出手，先掉到 0 HP 者落敗（同回合雙殺 → 比總傷害）。
// 回合上限用滿仍未分出勝負 → 比剩餘 HP、再比總傷害，最後平手判挑戰者勝。
function simulateBattle(cChar: DuelChar, oChar: DuelChar, b: DuelBattleConfig): DuelBattle {
  // 起始血量＝各自地下城血量上限（決鬥不消耗真實 hp_current），沒帶則退回設定值。
  const fallback = b.hp ?? 150;
  const hpC0 = cChar.hpMax ?? fallback;
  const hpO0 = oChar.hpMax ?? fallback;
  const maxRounds = b.maxRounds ?? 6;
  let hpC = hpC0;
  let hpO = hpO0;
  let dmgByC = 0;
  let dmgByO = 0;
  const rounds: DuelRound[] = [];
  let ko = false;

  for (let r = 1; r <= maxRounds; r++) {
    const cHit = { ...attackRoll(cChar, oChar, b), move: pickMove(b) };
    const oHit = { ...attackRoll(oChar, cChar, b), move: pickMove(b) };
    hpO = Math.max(0, hpO - cHit.dmg);
    hpC = Math.max(0, hpC - oHit.dmg);
    dmgByC += cHit.dmg;
    dmgByO += oHit.dmg;
    rounds.push({ r, cHit, oHit, hpC, hpO });
    if (hpC <= 0 || hpO <= 0) {
      ko = true;
      break;
    }
  }

  // 同歸於盡：雙方同回合一起倒下 → 不比傷害，改由接下決鬥者（對手）拿彩池
  const mutualKO = hpC <= 0 && hpO <= 0;

  let challengerWins: boolean;
  if (mutualKO) challengerWins = false; // 接下者（對手）勝
  else if (hpC !== hpO) challengerWins = hpC > hpO;
  else if (dmgByC !== dmgByO) challengerWins = dmgByC > dmgByO;
  else challengerWins = true; // 完全平手 → 判挑戰者勝

  return { rounds, hpC, hpO, dmgByC, dmgByO, ko, challengerWins, mutualKO, hpC0, hpO0 };
}

async function getBalance(client: Client, userId: string, guildId: string): Promise<number> {
  const doc = await client.userCoinsCollection
    .findOne({ userId, guildId })
    .catch(() => null);
  return doc?.totalCoins || 0;
}

export interface CreateDuelArgs {
  guildId: string;
  channelId: string;
  challengerId: string;
  challengerName: string;
  opponentId: string;
  opponentName: string;
  bet: number;
  member?: MemberLike;
}

export type CreateDuelResult =
  | { ok: true; duelId: string; bet: number; expiresAt: number }
  | { ok: false; reason: "disabled" | "already_pending" | "grant_failed" }
  | { ok: false; reason: "bad_bet"; minBet: number; maxBet: number }
  | { ok: false; reason: "daily_limit"; dailyLimit: number; todayCount: number }
  | { ok: false; reason: "pair_cooldown"; readyAt: number }
  | { ok: false; reason: "insufficient"; balance: number };

// 發起決鬥：扣除挑戰者賭注（託管），建立 pending 對局。
export async function createDuel(
  client: Client,
  { guildId, channelId, challengerId, challengerName, opponentId, opponentName, bet, member }: CreateDuelArgs,
): Promise<CreateDuelResult> {
  const c = cfg();
  if (!dungeon.enabled || !c.enabled) return { ok: false as const, reason: "disabled" as const };
  if (!client.duelGamesCollection || !client.userCoinsCollection) {
    return { ok: false as const, reason: "disabled" as const };
  }

  const minBet = c.minBet ?? 10;
  const maxBet = c.maxBet ?? 5000;
  if (!Number.isFinite(bet) || bet < minBet || bet > maxBet) {
    return { ok: false as const, reason: "bad_bet" as const, minBet, maxBet };
  }

  const existing = await client.duelGamesCollection.findOne({
    guild_id: guildId,
    challenger_id: challengerId,
    status: "pending",
  });
  if (existing) return { ok: false as const, reason: "already_pending" as const };

  // 每日場次上限（以挑戰者當日已完成的發起場數計）
  const dailyLimit = c.dailyLimit ?? 0;
  if (dailyLimit > 0) {
    const dayStart = DateTime.now().setZone(TZ).startOf("day").toJSDate();
    const todayCount = await client.duelGamesCollection
      .countDocuments({
        guild_id: guildId,
        challenger_id: challengerId,
        status: "completed",
        completed_at: { $gte: dayStart },
      })
      .catch(() => 0);
    if (todayCount >= dailyLimit) {
      return { ok: false as const, reason: "daily_limit" as const, dailyLimit, todayCount };
    }
  }

  // 同對手冷卻：近 N 小時內與同一對手（不分方向）已對戰過則擋下
  const pairCdMs = c.samePairCooldownMs ?? 0;
  if (pairCdMs > 0) {
    const since = new Date(Date.now() - pairCdMs);
    const recent = await client.duelGamesCollection
      .findOne(
        {
          guild_id: guildId,
          status: "completed",
          completed_at: { $gte: since },
          $or: [
            { challenger_id: challengerId, opponent_id: opponentId },
            { challenger_id: opponentId, opponent_id: challengerId },
          ],
        },
        { sort: { completed_at: -1 } }
      )
      .catch(() => null);
    if (recent?.completed_at) {
      const readyAt = new Date(recent.completed_at).getTime() + pairCdMs;
      return { ok: false as const, reason: "pair_cooldown" as const, readyAt };
    }
  }

  const balance = await getBalance(client, challengerId, guildId);
  if (balance < bet) return { ok: false as const, reason: "insufficient" as const, balance };

  const duelId = crypto.randomUUID();

  const debit = await grantCoins(client, {
    userId: challengerId,
    guildId,
    username: challengerName,
    amount: -bet,
    source: "duel_stake",
    member,
    meta: { duelId, role: "challenger" },
  });
  if (!debit) return { ok: false as const, reason: "grant_failed" as const };

  const now = Date.now();
  const expiresAt = now + (c.acceptWindowMs ?? 120000);
  await client.duelGamesCollection.insertOne({
    duel_id: duelId,
    guild_id: guildId,
    channel_id: channelId,
    challenger_id: challengerId,
    challenger_name: challengerName,
    opponent_id: opponentId,
    opponent_name: opponentName,
    bet,
    status: "pending",
    created_at: new Date(),
    expires_at: new Date(expiresAt),
  });

  return { ok: true as const, duelId, bet, expiresAt };
}

export type AcceptDuelResult =
  | {
      ok: false;
      reason: "disabled" | "not_found" | "expired" | "not_opponent" | "grant_failed" | "race";
    }
  | { ok: false; reason: "insufficient"; balance: number }
  | {
      ok: true;
      duel: WithId<DuelGame>;
      winnerId: string;
      loserId: string;
      challengerWins: boolean;
      mutualKO: boolean;
      challenger: DuelChar;
      opponent: DuelChar;
      battle: DuelBattle;
      pot: number;
      rakeAmount: number;
      winnerBalance: number | null;
    };

// 對手接受：扣其賭注、判定勝負、發放彩池。
export async function acceptDuel(
  client: Client,
  {
    duelId,
    opponentId,
    opponentName,
    member,
  }: { duelId: string; opponentId: string; opponentName: string; member?: MemberLike },
): Promise<AcceptDuelResult> {
  if (!client.duelGamesCollection) return { ok: false as const, reason: "disabled" as const };
  const c = cfg();

  const duel = await client.duelGamesCollection.findOne({ duel_id: duelId });
  if (!duel || duel.status !== "pending") return { ok: false as const, reason: "not_found" as const };
  if (Date.now() > new Date(duel.expires_at).getTime()) {
    return { ok: false as const, reason: "expired" as const };
  }
  if (opponentId !== duel.opponent_id) return { ok: false as const, reason: "not_opponent" as const };

  const balance = await getBalance(client, opponentId, duel.guild_id);
  if (balance < duel.bet) return { ok: false as const, reason: "insufficient" as const, balance };

  // 扣對手賭注
  const debit = await grantCoins(client, {
    userId: opponentId,
    guildId: duel.guild_id,
    username: opponentName,
    amount: -duel.bet,
    source: "duel_stake",
    member,
    meta: { duelId, role: "opponent" },
  });
  if (!debit) return { ok: false as const, reason: "grant_failed" as const };

  // 鎖定對局，避免重複接受
  const locked = await client.duelGamesCollection.findOneAndUpdate(
    { duel_id: duelId, status: "pending" },
    { $set: { status: "resolving", updated_at: new Date() } },
    { returnDocument: "after" }
  );
  if (!locked) {
    // 已被處理（接受/取消/逾時）→ 退回剛扣的賭注
    await grantCoins(client, {
      userId: opponentId,
      guildId: duel.guild_id,
      username: opponentName,
      amount: duel.bet,
      source: "duel_refund",
      member,
      meta: { duelId, reason: "race" as const },
    }).catch(() => {});
    return { ok: false as const, reason: "race" as const };
  }

  // 判定勝負：多回合對戰模擬（攻擊力 / 防禦 / 爆擊率 + 隨機事件），詳見 simulateBattle。
  // 這支 require 刻意留在函式裡：dungeonService 會循環拉回 buff/buffResolver，
  // 改成頂層 import 會把載入順序綁死。
  const dungeonService = require("./dungeonService") as typeof import("./dungeonService");
  const [cProfile, oProfile] = await Promise.all([
    getOrCreate(client, duel.challenger_id, duel.guild_id),
    getOrCreate(client, opponentId, duel.guild_id),
  ]);
  // 起始血量與地下城同口徑（含等級 / 食物 / 公會 / 世界事件 buff），但不消耗真實 hp_current。
  const [cHpMax, oHpMax] = await Promise.all([
    dungeonService.effectiveHpMax(client, {
      userId: duel.challenger_id,
      guildId: duel.guild_id,
      profile: cProfile,
    }),
    dungeonService.effectiveHpMax(client, {
      userId: opponentId,
      guildId: duel.guild_id,
      profile: oProfile,
    }),
  ]);
  const cChar: DuelChar = { ...combatStats(cProfile), name: duel.challenger_name, hpMax: cHpMax };
  const oChar: DuelChar = { ...combatStats(oProfile), name: opponentName, hpMax: oHpMax };
  const battle = simulateBattle(cChar, oChar, c.battle || {});
  const { challengerWins, mutualKO } = battle;
  const winnerId = challengerWins ? duel.challenger_id : opponentId;
  const winnerName = challengerWins ? duel.challenger_name : opponentName;
  const loserId = challengerWins ? opponentId : duel.challenger_id;

  // 彩池抽水：雙方各押 bet（共 2×bet），系統抽 systemRakePct，餘額給勝者
  const rakePct = c.systemRakePct ?? 0;
  const grossPot = duel.bet * 2;
  const pot = Math.floor(grossPot * (1 - rakePct));
  const rakeAmount = grossPot - pot;
  const winnerMember = challengerWins ? null : member; // member 為對手；挑戰者 member 不在手上
  const payout = await grantCoins(client, {
    userId: winnerId,
    guildId: duel.guild_id,
    username: winnerName,
    amount: pot,
    source: "duel_payout",
    member: winnerMember,
    meta: { duelId, bet: duel.bet, rake: rakeAmount },
  });

  await client.duelGamesCollection.updateOne(
    { duel_id: duelId },
    {
      $set: {
        status: "completed",
        winner_id: winnerId,
        loser_id: loserId,
        hp_challenger: battle.hpC,
        hp_opponent: battle.hpO,
        battle_rounds: battle.rounds.length,
        pot,
        rake: rakeAmount,
        completed_at: new Date(),
        updated_at: new Date(),
      },
    }
  );

  return {
    ok: true as const,
    duel,
    winnerId,
    loserId,
    challengerWins,
    mutualKO,
    challenger: cChar,
    opponent: oChar,
    battle,
    pot,
    rakeAmount,
    winnerBalance: payout?.doc?.totalCoins ?? null,
  };
}

export interface DuelHistory {
  recent: WithId<DuelGame>[];
  wins: number;
  losses: number;
  total: number;
}

// 個人決鬥戰績：最近 N 場 + 累積勝負。
export async function getHistory(
  client: Client,
  { guildId, userId, limit = 10 }: { guildId: string; userId: string; limit?: number },
): Promise<DuelHistory> {
  if (!client.duelGamesCollection) {
    return { recent: [], wins: 0, losses: 0, total: 0 };
  }
  const participantFilter: Filter<DuelGame> = {
    guild_id: guildId,
    status: "completed",
    $or: [{ challenger_id: userId }, { opponent_id: userId }],
  };
  const [recent, wins, total] = await Promise.all([
    client.duelGamesCollection
      .find(participantFilter)
      .sort({ completed_at: -1 })
      .limit(limit)
      .toArray()
      .catch(() => [] as WithId<DuelGame>[]),
    client.duelGamesCollection
      .countDocuments({ guild_id: guildId, status: "completed", winner_id: userId })
      .catch(() => 0),
    client.duelGamesCollection.countDocuments(participantFilter).catch(() => 0),
  ]);
  return { recent, wins, losses: total - wins, total };
}

export type DeclineDuelResult =
  | { ok: true; duel: WithId<DuelGame>; byUserId: string }
  | { ok: false; reason: "disabled" | "not_found" | "not_participant" | "race" };

// 拒絕 / 取消：退回挑戰者賭注。
export async function declineDuel(
  client: Client,
  { duelId, byUserId }: { duelId: string; byUserId: string },
): Promise<DeclineDuelResult> {
  if (!client.duelGamesCollection) return { ok: false as const, reason: "disabled" as const };

  const duel = await client.duelGamesCollection.findOne({ duel_id: duelId });
  if (!duel || duel.status !== "pending") return { ok: false as const, reason: "not_found" as const };
  if (byUserId !== duel.opponent_id && byUserId !== duel.challenger_id) {
    return { ok: false as const, reason: "not_participant" as const };
  }

  const locked = await client.duelGamesCollection.findOneAndUpdate(
    { duel_id: duelId, status: "pending" },
    { $set: { status: "declined", declined_by: byUserId, updated_at: new Date() } },
    { returnDocument: "after" }
  );
  if (!locked) return { ok: false as const, reason: "race" as const };

  await grantCoins(client, {
    userId: duel.challenger_id,
    guildId: duel.guild_id,
    username: duel.challenger_name,
    amount: duel.bet,
    source: "duel_refund",
    meta: { duelId, reason: "declined" as const },
  }).catch(() => {});

  return { ok: true as const, duel, byUserId };
}

// 逾時清理（cron 用）：退回挑戰者賭注。
export async function expireDuel(client: Client, duel: DuelGame): Promise<boolean> {
  const locked = await client.duelGamesCollection.findOneAndUpdate(
    { duel_id: duel.duel_id, status: "pending" },
    { $set: { status: "expired", updated_at: new Date() } },
    { returnDocument: "after" }
  );
  if (!locked) return false;

  await grantCoins(client, {
    userId: duel.challenger_id,
    guildId: duel.guild_id,
    username: duel.challenger_name,
    amount: duel.bet,
    source: "duel_refund",
    meta: { duelId: duel.duel_id, reason: "expired" as const },
  }).catch(() => {});
  return true;
}
