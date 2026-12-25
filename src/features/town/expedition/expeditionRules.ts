// 接力遠征的純規則：路況、難度加成、收穫倍率與分配。不碰資料庫。
import { dungeon, town } from "../../../config";
import type { ExpeditionCondition, ExpeditionLeg, ExpeditionTactic, GearKey, JobKey } from "../../../types/db";
import { stochasticRound, type Rng } from "../sortie/rules";

export const cfg = () => town.expedition;

interface ConditionDef {
  weight: number;
  boost: number;
  counter?: JobKey;
  counterYield?: number;
  coinMult?: number;
  rare?: boolean;
}

export const conditionDef = (key: ExpeditionCondition): ConditionDef => (cfg().conditions as Record<string, ConditionDef>)[key];

export const CONDITIONS: Record<ExpeditionCondition, { name: string; emoji: string }> = {
  calm: { name: "平靜小徑", emoji: "🍃" },
  rocks: { name: "落石", emoji: "🪨" },
  miasma: { name: "毒霧", emoji: "🌫️" },
  beasts: { name: "獸群", emoji: "🐺" },
  market: { name: "黑市岔路", emoji: "🏮" },
  treasure: { name: "寶藏室", emoji: "💎" },
};

export const TACTICS: Record<ExpeditionTactic, { name: string; emoji: string }> = {
  push: { name: "開路", emoji: "⚔️" },
  guard: { name: "穩守", emoji: "🛡️" },
  scout: { name: "偵查", emoji: "🔭" },
  vault: { name: "開寶庫", emoji: "🗝️" },
  safe: { name: "穩拿", emoji: "🎒" },
  rescue: { name: "護送回城", emoji: "🏠" },
};

const pct = (v: number) => `${Math.round(v * 100)}%`;

export function tacticDesc(key: ExpeditionTactic): string {
  const c = cfg();
  const desc: Record<ExpeditionTactic, string> = {
    push: `本棒收穫 +${pct(c.tactics.push.yield)}（下一棒打贏才入帳），下一棒怪物強 ${pct(c.tactics.push.nextBoost)}`,
    guard: `下一棒怪物弱 ${pct(-c.tactics.guard.nextBoost)}`,
    scout: `下一棒怪物弱 ${pct(-c.tactics.scout.nextBoost)}，公開之後的路況`,
    vault: `稀有素材機率 ×${c.finales.vault.rareMult}，本棒怪物強 ${pct(c.finales.vault.boost)}`,
    safe: "照常收穫",
    rescue: `本棒收穫 ${pct(c.finales.rescue.yield)}，打贏救回前面扣掉的部分（你打得比那一棒淺就只救回一部分），${pct(c.finales.rescue.share)} 歸你`,
  };
  return desc[key];
}

export interface TacticContext {
  veteran?: boolean;
  /** 路況已經看得到了 */
  revealed?: boolean;
  /** 前面有打輸的棒次 */
  hasLoss?: boolean;
  /** 自己選了比打得到的更淺的樓層 */
  lowered?: boolean;
}

/** 第幾棒能選哪些戰術。不會有作用的選項直接不給。 */
export function tacticsFor(
  legIndex: number,
  { veteran = true, revealed = false, hasLoss = false, lowered = false }: TacticContext = {},
): ExpeditionTactic[] {
  if (legIndex >= cfg().legs - 1) {
    return ["safe", ...(lowered ? [] : ["vault" as const]), ...(hasLoss ? ["rescue" as const] : [])];
  }
  // 偵查只在第一棒有用：之後的人本來就看得到下一棒
  return legIndex === 0 && veteran && !revealed ? ["guard", "push", "scout"] : ["guard", "push"];
}

export function rollConditions(count: number, rng: Rng = Math.random): ExpeditionCondition[] {
  const entries = Object.entries(cfg().conditions as Record<string, ConditionDef>);
  const total = entries.reduce((s, [, d]) => s + d.weight, 0);
  return Array.from({ length: count }, () => {
    let roll = rng() * total;
    for (const [key, def] of entries) {
      roll -= def.weight;
      if (roll < 0) return key as ExpeditionCondition;
    }
    return "calm";
  });
}

export interface LegInput {
  legIndex: number;
  /** 接棒者實際打的樓層 */
  floor: number;
  condition: ExpeditionCondition;
  previous: ExpeditionTactic | null;
  tactic: ExpeditionTactic;
  food: GearKey | null;
  kit: GearKey | null;
  job: JobKey | null;
  hunterEase: number;
  explorerYield: number;
  rareMult: number;
  /** 自選淺樓層：這一棒不出稀有素材 */
  lowered?: boolean;
}

export interface LegMods {
  /** 怪物血量與攻擊的總加成（各項相加） */
  boost: number;
  countered: boolean;
  yieldMult: number;
  /** 剋制職業的加給，整份歸接棒的人 */
  bonusPct: number;
  /** 開路的加成比例，下一棒打贏才入帳 */
  heldPct: number;
  coinMult: number;
  rare: boolean;
  rareMult: number;
}

export function legMods(input: LegInput): LegMods {
  const c = cfg();
  const def = conditionDef(input.condition);
  const countered = !!def.counter && def.counter === input.job;
  let penalty = countered ? 0 : def.boost;
  const reduce = input.kit ? (c.kitReduce as Record<string, number>)[input.kit] ?? 0 : 0;
  if (penalty > 0) penalty = Math.max(0, penalty - reduce);

  const previous = input.previous ? (c.tactics as Record<string, { nextBoost?: number } | undefined>)[input.previous]?.nextBoost ?? 0 : 0;
  const finale = input.tactic === "vault" ? c.finales.vault.boost : 0;
  const food = input.food ? (c.food as Record<string, number>)[input.food] ?? 0 : 0;
  const legBoost = (c.legBoostByFloor as Record<string, number[] | undefined>)[String(input.floor)] ?? c.legBoost;
  const boost = legBoost[input.legIndex] + penalty + previous + finale - food - input.hunterEase;

  let yieldMult = 1 + input.explorerYield;
  if (input.tactic === "rescue") yieldMult += c.finales.rescue.yield;

  return {
    boost: Math.max(-0.5, Math.round(boost * 100) / 100),
    countered,
    yieldMult,
    bonusPct: countered ? def.counterYield ?? 0 : 0,
    heldPct: input.tactic === "push" ? c.tactics.push.yield : 0,
    coinMult: def.coinMult ?? 1,
    rare: !input.lowered && (!!def.rare || input.legIndex >= c.legs - 1),
    rareMult: input.rareMult * (input.tactic === "vault" ? c.finales.vault.rareMult : 1),
  };
}

export interface Share {
  userId: string;
  items: Record<string, number>;
  coins: number;
  legs: number;
}

export const relayBonus = (legs: Pick<ExpeditionLeg, "userId">[]): number => {
  const people = new Set(legs.map((l) => l.userId)).size;
  return cfg().relayBonus[Math.min(people, cfg().relayBonus.length) - 1] ?? 0;
};

const floorReward = (floor: number): number =>
  (dungeon.floors as { floor: number; rewardMultiplier: number }[]).find((f) => f.floor === floor)?.rewardMultiplier ?? 1;

/** 救回量依護送者樓層：打得比較淺，只救回獎勵倍率比例的部分。 */
export const recoverRatio = (rescuerFloor: number, lostFloor: number): number =>
  Math.min(1, floorReward(rescuerFloor) / floorReward(lostFloor));

/**
 * 分配：每一棒先拿自己收穫的 ownSharePct，其餘依棒次平分，再乘接力加成。
 * 剋制加給整份歸接棒的人。mentors 裡的人另加系統給的帶人加給。
 */
export function splitPool(legs: ExpeditionLeg[], mentors: Set<string> = new Set(), rng: Rng = Math.random): Share[] {
  const own = cfg().ownSharePct;
  const bonus = 1 + relayBonus(legs);
  const rescue = legs.find((l) => l.tactic === "rescue" && l.won);
  const rescuer = rescue?.userId;
  const recovered = (leg: ExpeditionLeg) => (rescue ? recoverRatio(rescue.floor, leg.floor) : 0);
  const rescueShare = cfg().finales.rescue.share;
  const users = [...new Set(legs.map((l) => l.userId))];

  const haulOf = (leg: ExpeditionLeg) => {
    const items = { ...leg.items };
    let coins = leg.coins;
    const add = (extra: { items: Record<string, number>; coins: number }, ratio = 1) => {
      for (const [field, qty] of Object.entries(extra.items)) items[field] = (items[field] || 0) + qty * ratio;
      coins += extra.coins * ratio;
    };
    if (leg.held && legs[legs.indexOf(leg) + 1]?.won) add(leg.held);
    // 救回來的部分，護送者先抽成，剩下的照原本的分法
    if (rescue) add(leg.lost, recovered(leg) * (1 - rescueShare));
    return { items, coins };
  };

  return users.map((userId) => {
    const mine = legs.filter((l) => l.userId === userId);
    const factor = bonus * (mentors.has(userId) ? 1 + cfg().mentorBonus : 1);
    const items: Record<string, number> = {};
    let coins = 0;
    for (const leg of legs) {
      const haul = haulOf(leg);
      const portion = (leg.userId === userId ? own : 0) + ((1 - own) * mine.length) / legs.length;
      for (const [field, qty] of Object.entries(haul.items)) items[field] = (items[field] || 0) + qty * portion;
      coins += haul.coins * portion;
    }
    for (const leg of mine) {
      for (const [field, qty] of Object.entries(leg.bonus.items)) items[field] = (items[field] || 0) + qty;
      coins += leg.bonus.coins;
    }
    if (userId === rescuer) {
      for (const leg of legs) {
        const ratio = recovered(leg) * rescueShare;
        for (const [field, qty] of Object.entries(leg.lost.items)) items[field] = (items[field] || 0) + qty * ratio;
        coins += leg.lost.coins * ratio;
      }
    }
    // 去掉浮點誤差，整數份量才不會被捨掉或機率進位
    const scaled = (v: number) => Math.round(v * factor * 1000) / 1000;
    const rounded: Record<string, number> = {};
    for (const [field, qty] of Object.entries(items)) {
      const value = stochasticRound(scaled(qty), rng);
      if (value > 0) rounded[field] = value;
    }
    return { userId, items: rounded, coins: Math.floor(scaled(coins)), legs: mine.length };
  });
}
