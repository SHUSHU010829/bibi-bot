// 魔王個人戰績：每場結算時，每位參戰者一筆（打了多少血、出幾刀、被反擊幾次），
// 另寫一筆 user_id=null 的場次摘要列。下一場的血量就是用這份數據預估「會來的人大概打得出多少」。
//
// 為什麼不直接讀 BossEvents / BossDamageLogs：前者 30 天就清掉、後者是逐刀紀錄，
// 拿來算「每人近 5 場平均」又慢又短。這裡一場一人一筆，保留 180 天（TTL 錨在 settledAt）。
import type { Client } from "discord.js";
import type { AnyBulkWriteOperation, Collection, WithId } from "mongodb";
import { DateTime } from "luxon";
import { boss } from "../../config";
import logger = require("../../utils/logger");
import type {
  BossDamageLogDoc,
  BossEventDoc,
  BossPlayerStatDoc,
  BossSpawnSource,
} from "../../types/db";

/** config: boss.adaptiveHp（這支只用到預估相關的那幾個） */
interface AdaptiveHpCfg {
  unusedHitWeight?: number;
  windowFights?: number;
  weekendDays?: number[];
  minFights?: number;
  perPlayerFights?: number;
  recencyDecay?: number;
  newcomerAllowance?: boolean;
}

/** settleBoss 算好的排行榜一列 */
export interface RankingRow {
  userId: string;
  username?: string;
  damage: number;
  attacks?: number;
  counters?: number;
}

/** forecast() 預估的一名玩家 */
export interface ForecastPlayer {
  userId: string;
  username: string;
  /** 出席率（0–1） */
  attendance: number;
  /** 近 N 場的每刀平均傷害（新的權重高） */
  perSlot: number;
  fightsSeen: number;
  expected: number;
}

/** 從細到粗，forecast 實際用到哪一層資料 */
export type ForecastScope = "same_day" | "same" | "all" | "none";

export interface Forecast {
  expected: number;
  regulars: number;
  newcomer: number;
  newcomerPerFight: number;
  hitsPerPlayer: number;
  fights: number;
  scope: ForecastScope;
  dayType?: "weekday" | "weekend";
  players: ForecastPlayer[];
}

function acfg(): AdaptiveHpCfg {
  return (boss?.adaptiveHp || {}) as AdaptiveHpCfg;
}

function col(client: Client): Collection<BossPlayerStatDoc> | null {
  return client.bossPlayerStatsCollection || null;
}

// 某位參戰者這場「本來打得出多少」。
// 打死的場次傷害被血量封頂，直接拿來預估會讓下一場血量長不上去（死得越快、預估越低），
// 所以要補上沒砍出去的刀：依結算當下剩餘體力還砍得動幾刀（被反擊的空刀也耗體力，照本場反擊率攤進去）。
// 以「剩餘刀數 × unusedHitWeight」為下限：體力見底的人仍可能靠回體、藥水再砍幾刀；查不到體力時也用它。
export function potentialDamage(
  { damage, hits, counters, attackLimit, killed, stamina }: {
    damage: number;
    hits: number;
    counters: number;
    attackLimit: number;
    killed: boolean;
    stamina?: number;
  },
  unusedWeight = acfg().unusedHitWeight ?? 0.5,
): number {
  if (!killed || hits <= 0) return damage;
  const unused = Math.max(0, attackLimit - hits);
  const staminaPerHit = (hits + counters * 2) / hits;
  const affordable = Math.min(unused, (stamina ?? 0) / staminaPerHit);
  return Math.round(damage + Math.max(affordable, unused * unusedWeight) * (damage / hits));
}

// attackLimit 由 bossEngine 算好傳進來（本場基礎出刀數＋號角），本模組不 require engine 以免循環。
export async function recordFight(
  client: Client,
  {
    bossDoc,
    ranking,
    logs,
    killed,
    barsBroken,
    attackLimit,
    effortRatio,
    staminaOf,
  }: {
    bossDoc: BossEventDoc | null;
    ranking?: RankingRow[];
    logs?: BossDamageLogDoc[];
    killed?: boolean;
    barsBroken?: number;
    attackLimit?: number;
    effortRatio?: number | null;
    /** userId → 結算當下剩餘體力 */
    staminaOf?: Map<string, number>;
  },
): Promise<void> {
  const c = col(client);
  if (!c || !bossDoc) return;
  const settledAt = new Date();
  const itemDmg = new Map<string, number>();
  for (const l of logs || []) {
    if (l.via_item && !l.is_counter) itemDmg.set(l.user_id, (itemDmg.get(l.user_id) || 0) + (l.damage || 0));
  }
  const base = {
    guild_id: bossDoc.guild_id,
    boss_id: bossDoc.boss_id,
    spawn_source: bossDoc.spawn_source || "scheduled",
    max_hp: bossDoc.max_hp || 0,
    bars_total: bossDoc.bars_total || 1,
    bars_broken: barsBroken || 0,
    killed: !!killed,
    attack_limit: Math.max(1, attackLimit || 1),
    fight_started_at: bossDoc.started_at || Date.now(),
    settledAt,
  };
  const totalDamage = (ranking || []).reduce((s, r) => s + (r.damage || 0), 0);
  const ops: AnyBulkWriteOperation<BossPlayerStatDoc>[] = (ranking || []).map((r) => ({
    updateOne: {
      filter: { boss_id: bossDoc.boss_id, user_id: r.userId },
      update: {
        $set: {
          ...base,
          user_id: r.userId,
          username: r.username || "",
          damage: r.damage || 0,
          item_damage: itemDmg.get(r.userId) || 0,
          hits: Math.max(0, (r.attacks || 0) - (r.counters || 0)),
          counters: r.counters || 0,
          capacity_damage: potentialDamage({
            damage: r.damage || 0,
            hits: Math.max(0, (r.attacks || 0) - (r.counters || 0)),
            counters: r.counters || 0,
            attackLimit: base.attack_limit,
            killed: base.killed,
            stamina: staminaOf?.get(r.userId),
          }),
        },
      },
      upsert: true,
    },
  }));
  ops.push({
    updateOne: {
      filter: { boss_id: bossDoc.boss_id, user_id: null },
      update: {
        $set: {
          ...base,
          user_id: null,
          participants: (ranking || []).length,
          total_damage: totalDamage,
          hp_ratio: bossDoc.hp_ratio ?? null,
          effort_ratio: typeof effortRatio === "number" ? effortRatio : null,
        },
      },
      upsert: true,
    },
  });
  await c.bulkWrite(ops, { ordered: false })
    .catch((e: Error) => logger.error(`[BOSS] 戰績寫入失敗 ${bossDoc.boss_id}: ${e.message}`));
}

// 平日 / 週末：上線人數差很多，出席率要分開算。時區跟排程同一個。
function dayTypeOf(ms: number): "weekday" | "weekend" {
  const tz = boss?.saturdaySpawn?.timezone || "Asia/Taipei";
  const weekend = acfg().weekendDays || [6, 7];
  return weekend.includes(DateTime.fromMillis(ms, { zone: tz }).weekday) ? "weekend" : "weekday";
}

// 最近的場次摘要，由細到粗：同類型＋同為平日/週末 → 同類型 → 全部，哪一層先湊滿 minFights 就用哪層。
// at：要預估的那場的時間（決定平日/週末）；不傳就不分。
export async function recentFights(
  client: Client,
  guildId: string,
  spawnSource?: BossSpawnSource | null,
  limit?: number,
  before?: number | null,
  at?: number | null,
): Promise<{
  fights: BossPlayerStatDoc[];
  scope: ForecastScope;
  dayType?: "weekday" | "weekend";
}> {
  const c = col(client);
  if (!c) return { fights: [], scope: "none" };
  const n = limit ?? acfg().windowFights ?? 10;
  const min = acfg().minFights ?? 3;
  const when = before != null ? { fight_started_at: { $lt: before } } : {};
  if (spawnSource) {
    const pool = await c.find({ guild_id: guildId, user_id: null, spawn_source: spawnSource, ...when })
      .sort({ fight_started_at: -1 }).limit(n * 4).toArray().catch(() => [] as WithId<BossPlayerStatDoc>[]);
    if (at != null) {
      const dayType = dayTypeOf(at);
      const sameDay = pool.filter((f) => dayTypeOf(f.fight_started_at) === dayType).slice(0, n);
      if (sameDay.length >= min) return { fights: sameDay, scope: "same_day", dayType };
    }
    const same = pool.slice(0, n);
    if (same.length >= min) return { fights: same, scope: "same" };
  }
  const all = await c.find({ guild_id: guildId, user_id: null, ...when })
    .sort({ fight_started_at: -1 }).limit(n).toArray().catch(() => [] as WithId<BossPlayerStatDoc>[]);
  return { fights: all, scope: "all" };
}

// 每場從開打到打死花了幾毫秒（boss_id → ms）。逃走的場次、BossEvents 已過期清掉的場次不會在裡面。
export async function killDurations(client: Client, bossIds: string[]): Promise<Map<string, number>> {
  if (!client.bossEventsCollection || !bossIds.length) return new Map();
  const docs = await client.bossEventsCollection
    .find({ boss_id: { $in: bossIds }, status: "defeated" })
    .toArray().catch(() => [] as WithId<BossEventDoc>[]);
  return new Map(docs.flatMap((d) => (d.killed_at ? [[d.boss_id, d.killed_at - d.started_at] as const] : [])));
}

// 近期權重平均：rows 已依時間新到舊排好，第 i 筆權重 decay^i。
function weightedAvg(values: number[], decay: number): number {
  let sum = 0;
  let w = 0;
  values.forEach((v, i) => {
    const wi = Math.pow(decay, i);
    sum += v * wi;
    w += wi;
  });
  return w > 0 ? sum / w : 0;
}

// 預估下一場「全場打得出多少傷害」：
//   每位近期出現過的玩家：出席率 × 近 N 場每刀平均（新的權重高）× 本場出刀數，全部加總；
//   再加上「新面孔」的平均貢獻（近期每場平均冒出幾個新人 × 新人首場每刀平均）。
// 每刀平均＝damage / attack_limit：用「可出刀數」而不是實際出刀數，體力不夠、沒打滿的人自然算得比較低。
// before：只看這個時間點以前的資料，用來還原「某場開打前」的預估名單。
// at：要預估的那場在什麼時候（平日/週末出席率不同），預設現在。
export async function forecast(
  client: Client,
  guildId: string,
  spawnSource: BossSpawnSource | null | undefined,
  hitsPerPlayer: number,
  { before, at = Date.now() }: { before?: number | null; at?: number | null } = {},
): Promise<Forecast | null> {
  const a = acfg();
  const c = col(client);
  const { fights, scope, dayType } = await recentFights(client, guildId, spawnSource, undefined, before, at);
  if (!c || fights.length < (a.minFights ?? 3)) return null;

  const bossIds = fights.map((f) => f.boss_id);
  const windowRows = await c.find({ guild_id: guildId, boss_id: { $in: bossIds }, user_id: { $ne: null } })
    .toArray().catch(() => [] as WithId<BossPlayerStatDoc>[]);
  const attendance = new Map<string, number>();
  for (const r of windowRows) {
    if (r.user_id == null) continue;
    attendance.set(r.user_id, (attendance.get(r.user_id) || 0) + 1);
  }
  const userIds = [...attendance.keys()];
  if (!userIds.length) return null;

  // 個人近況不分場次類型（已用每刀平均換算過），取每人最近 perPlayerFights 場。
  const perN = a.perPlayerFights ?? 5;
  const decay = a.recencyDecay ?? 0.85;
  const history = await c.find({
    guild_id: guildId,
    user_id: { $in: userIds },
    ...(before != null ? { fight_started_at: { $lt: before } } : {}),
  })
    .sort({ fight_started_at: -1 }).toArray().catch(() => [] as WithId<BossPlayerStatDoc>[]);
  const byUser = new Map<string, BossPlayerStatDoc[]>();
  for (const r of history) {
    if (r.user_id == null) continue;
    if (!byUser.has(r.user_id)) byUser.set(r.user_id, []);
    byUser.get(r.user_id)!.push(r);
  }

  const players: ForecastPlayer[] = [];
  for (const uid of userIds) {
    const rows = byUser.get(uid) || [];
    const recent = rows.slice(0, perN);
    const perSlot = weightedAvg(
      recent.map((r) => (r.capacity_damage ?? r.damage ?? 0) / Math.max(1, r.attack_limit || 1)),
      decay,
    );
    const rate = (attendance.get(uid) || 0) / fights.length;
    players.push({
      userId: uid,
      username: recent[0]?.username || "",
      attendance: rate,
      perSlot,
      fightsSeen: rows.length,
      expected: rate * perSlot * hitsPerPlayer,
    });
  }
  players.sort((x, y) => y.expected - x.expected);
  const regulars = players.reduce((s, p) => s + p.expected, 0);

  // 新面孔：在這個視窗裡第一次出現（保留期間內最早的一筆就落在視窗內）的人。
  // 視窗最舊那一場不算：資料就從那裡開始，那場的人只是「看不到更早的紀錄」，不是新人。
  let newcomer = 0;
  let newcomerPerFight = 0;
  if (a.newcomerAllowance && fights.length > 1) {
    const oldest = fights[fights.length - 1].boss_id;
    const windowSet = new Set(bossIds.filter((id) => id !== oldest));
    const firsts: number[] = [];
    for (const uid of userIds) {
      const rows = byUser.get(uid) || [];
      const first = rows[rows.length - 1];
      if (first && windowSet.has(first.boss_id)) firsts.push((first.damage || 0) / Math.max(1, first.attack_limit || 1));
    }
    newcomerPerFight = firsts.length / (fights.length - 1);
    const avgFirst = firsts.length ? firsts.reduce((s, v) => s + v, 0) / firsts.length : 0;
    newcomer = newcomerPerFight * avgFirst * hitsPerPlayer;
  }

  return {
    expected: regulars + newcomer,
    regulars,
    newcomer,
    newcomerPerFight,
    hitsPerPlayer,
    fights: fights.length,
    scope,
    dayType,
    players,
  };
}

// 個人戰績：最近 N 場 + 平均 / 最佳 / 出席率（出席率以同期間的場次摘要為分母）。
export async function playerSummary(
  client: Client,
  guildId: string,
  userId: string,
  limit = 10,
): Promise<{
  rows: BossPlayerStatDoc[];
  avgDamage?: number;
  perSlot?: number;
  best?: BossPlayerStatDoc | null;
  attendance?: number | null;
  windowFights?: number;
} | null> {
  const c = col(client);
  if (!c) return null;
  const rows = await c.find({ guild_id: guildId, user_id: userId })
    .sort({ fight_started_at: -1 }).limit(limit).toArray().catch(() => [] as WithId<BossPlayerStatDoc>[]);
  if (!rows.length) return { rows: [] };
  const fights = await c.find({ guild_id: guildId, user_id: null })
    .sort({ fight_started_at: -1 }).limit(limit).toArray().catch(() => [] as WithId<BossPlayerStatDoc>[]);
  const fightIds = new Set(fights.map((f) => f.boss_id));
  const attended = rows.filter((r) => fightIds.has(r.boss_id)).length;
  const totalDmg = rows.reduce((s, r) => s + (r.damage || 0), 0);
  const totalSlots = rows.reduce((s, r) => s + Math.max(1, r.attack_limit || 1), 0);
  const best = rows.reduce<BossPlayerStatDoc | null>(
    (b, r) => (!b || (r.damage || 0) > (b.damage || 0) ? r : b),
    null,
  );
  return {
    rows,
    avgDamage: totalDmg / rows.length,
    perSlot: totalSlots > 0 ? totalDmg / totalSlots : 0,
    best,
    attendance: fights.length ? attended / fights.length : null,
    windowFights: fights.length,
  };
}

// 某場打死時「照出席率本來會來、但還沒出手魔王就倒了」的常客，他們打得出的傷害。
// 名單用那場開打前的預估還原，所以跟當時設定血量的依據是同一批人。
export async function absentCapacity(
  client: Client,
  bossId: string,
): Promise<{ damage: number; players: number; attendees: number }> {
  const c = col(client);
  const none = { damage: 0, players: 0, attendees: 0 };
  if (!c) return none;
  const fight = await c.findOne({ boss_id: bossId, user_id: null }).catch(() => null);
  if (!fight) return none;
  const fc = await forecast(client, fight.guild_id, fight.spawn_source, fight.attack_limit || 1, {
    before: fight.fight_started_at,
    at: fight.fight_started_at,
  }).catch(() => null);
  const attendees = await c.find({ boss_id: fight.boss_id, user_id: { $ne: null } })
    .project({ user_id: 1 }).toArray().catch(() => [] as WithId<BossPlayerStatDoc>[]);
  const came = new Set(attendees.map((r) => r.user_id));
  let damage = 0;
  let players = 0;
  for (const p of fc?.players || []) {
    if (came.has(p.userId)) continue;
    damage += p.expected;
    players += p.attendance;
  }
  return { damage, players, attendees: came.size };
}
