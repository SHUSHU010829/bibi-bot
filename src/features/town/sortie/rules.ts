// 出勤的純規則：風險、份量、加成與失敗折扣。不碰資料庫，方便測試。
import { town } from "../../../config";
import type { SortieHaul, SortieLocation } from "../../../types/db";

export type Rng = () => number;

export const cfg = () => town.sortie;

/** 小數份量用機率進位，期望值不變 */
export function stochasticRound(value: number, rng: Rng = Math.random): number {
  const floor = Math.floor(value);
  return floor + (rng() < value - floor ? 1 : 0);
}

export function rollPortions(rng: Rng = Math.random): number {
  const { min, max } = cfg().portions;
  return Math.round((min + rng() * (max - min)) * 10) / 10;
}

/** 危險區升一級、冷卻類世界事件降一級 */
export function rollRisk(shift: number, rng: Rng = Math.random): number {
  const levels = cfg().risks.length;
  const base = Math.floor(rng() * levels);
  return Math.max(0, Math.min(levels - 1, base + shift));
}

export function yieldMultiplier({
  tripsBefore,
  tierIndex,
  buildingLevel,
}: {
  /** 今天同一地點已經出發過的趟數 */
  tripsBefore: number;
  tierIndex: number;
  buildingLevel: number;
}): { mult: number; notes: string[] } {
  const c = cfg();
  const notes: string[] = [];
  let mult = 1;
  if (tripsBefore === 0) {
    mult *= 1 + c.firstTripBonus;
    notes.push(`今天第一趟 +${Math.round(c.firstTripBonus * 100)}%`);
  } else if (tripsBefore + 1 >= c.fatigue.fromTrip) {
    mult *= 1 - c.fatigue.penalty;
    notes.push(`同一地點跑太多趟 −${Math.round(c.fatigue.penalty * 100)}%`);
  }
  const tier = c.tierYield[Math.max(0, Math.min(tierIndex, c.tierYield.length - 1))] ?? 1;
  if (tier > 1) {
    mult *= tier;
    notes.push(`工具 +${Math.round((tier - 1) * 100)}%`);
  }
  const building = c.guildBuildingYield[Math.max(0, Math.min(buildingLevel, c.guildBuildingYield.length - 1))] ?? 0;
  if (building > 0) {
    mult *= 1 + building;
    notes.push(`公會建築 +${Math.round(building * 100)}%`);
  }
  return { mult, notes };
}

function hash(input: string): number {
  let h = 2166136261;
  for (let i = 0; i < input.length; i += 1) {
    h ^= input.charCodeAt(i);
    h = Math.imul(h, 16777619);
  }
  return h >>> 0;
}

/** 每週熱區（稀有 ×2）與危險區（風險 +1），同一伺服器同一週固定 */
export function weeklyZones(guildId: string, week: string): { hot: SortieLocation; danger: SortieLocation } {
  const hot: SortieLocation[] = ["mine", "water", "dungeon"];
  // 地城沒有風險擲骰，不能當危險區
  const danger: SortieLocation[] = ["mine", "water"];
  return {
    hot: hot[hash(`hot:${guildId}:${week}`) % hot.length],
    danger: danger[hash(`danger:${guildId}:${week}`) % danger.length],
  };
}

export const emptyHaul = (): SortieHaul => ({
  items: {},
  coins: {},
  xp: 0,
  ores: [],
  fishes: [],
  workShifts: 0,
  battles: [],
});

export function addItem(haul: SortieHaul, field: string, qty: number): void {
  if (qty > 0) haul.items[field] = (haul.items[field] || 0) + qty;
}

export function addCoins(haul: SortieHaul, source: string, amount: number): void {
  if (amount > 0) haul.coins[source] = (haul.coins[source] || 0) + amount;
}

/** 第幾段的怪物加成；高樓層另外調，讓最高階裝備也要考慮收手 */
export function segmentBoost(floor: number, segment: number): number {
  const byFloor = cfg().dungeon.segmentBoostByFloor as Record<string, number[] | undefined>;
  return (byFloor[String(floor)] ?? cfg().dungeon.segmentBoost)[segment - 1] ?? 0;
}

/** 失敗只帶回三成。經驗與採集紀錄是做過的事，不打折。 */
export function keepOnFail(haul: SortieHaul, rng: Rng = Math.random): SortieHaul {
  const pct = cfg().failKeepPct;
  const items: Record<string, number> = {};
  for (const [field, qty] of Object.entries(haul.items)) {
    const kept = stochasticRound(qty * pct, rng);
    if (kept > 0) items[field] = kept;
  }
  const coins: Record<string, number> = {};
  for (const [source, amount] of Object.entries(haul.coins)) {
    const kept = Math.floor(amount * pct);
    if (kept > 0) coins[source] = kept;
  }
  return { ...haul, items, coins };
}
