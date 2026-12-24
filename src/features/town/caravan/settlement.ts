// 商隊結算的純計算。金額規則照提案的期望值表，不碰資料庫。
import { town } from "../../../config";

export interface CaravanInput {
  cargo: number;
  escorts: { userId: string; constable: boolean }[];
  raiders: { userId: string }[];
}

export interface CaravanOutcome {
  raidChance: number;
  raided: boolean;
  npcRaided: boolean;
  /** 貨主到貨金額（護衛酬勞已扣） */
  ownerGross: number;
  /** 每名護衛的酬勞（受週上限限制） */
  escortPay: number;
  /** 每名護衛拿回的押金與劫匪押金分紅（不算酬勞） */
  escortReturn: number;
  /** 每名劫匪拿到的總額（含退回的押金） */
  raiderTake: number;
}

export const cfg = () => town.caravan;
export const feeOf = (cargo: number) => Math.floor(cargo * cfg().feeRate);

export function raidChance({ escorts, raiders }: Pick<CaravanInput, "escorts" | "raiders">): number {
  if (!raiders.length) return 0;
  const c = cfg();
  return Math.max(0, c.raidBaseRate + c.raidSecondRate * (raiders.length - 1) - c.escortPenalty * escorts.length);
}

export function resolveCaravan({ cargo, escorts, raiders }: CaravanInput, rng: () => number = Math.random): CaravanOutcome {
  const c = cfg();
  const chance = raidChance({ escorts, raiders });
  const raided = raiders.length > 0 && rng() < chance;
  // 山賊只找完全沒人加入的商隊
  const npcRaided = !raiders.length && !escorts.length && rng() < c.npcRaidRate;
  let arrival = Math.round(cargo * (escorts.length ? c.escortedArrival : c.plainArrival));
  let escortPay = 0;
  let escortReturn = 0;
  let raiderTake = 0;

  if (raided) {
    arrival = Math.floor(arrival * c.raidOwnerKeep);
    const loot = Math.floor(cargo * c.raidLootPct) + escorts.length * c.deposit;
    raiderTake = Math.floor(loot / raiders.length) + c.deposit;
  } else {
    if (npcRaided) arrival = Math.floor(arrival * (1 - c.npcRaidTake));
    if (escorts.length) {
      escortPay = Math.floor(Math.floor(cargo * c.escortPayPct) / escorts.length);
      escortReturn = c.deposit + Math.floor((raiders.length * c.deposit) / escorts.length);
    }
  }
  return {
    raidChance: chance,
    raided,
    npcRaided,
    ownerGross: arrival - escortPay * escorts.length,
    escortPay,
    escortReturn,
    raiderTake,
  };
}
