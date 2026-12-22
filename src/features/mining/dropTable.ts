import { mining } from "../../config";
import { weightedRandom } from "./weightedRandom";
import * as eventEngine from "../event/eventEngine";

/**
 * 礦石定義。限時活動注入的礦石（eventExtraOres）不一定帶齊 weight / luckFactor /
 * minQty / maxQty，所以除了 name / emoji / price 以外都是選填——不能靠 mining.json
 * 推導，那會推出「每個礦都有 weight」這種比實際更窄的型別。
 */
export interface OreDef {
  name: string;
  emoji: string;
  price: number;
  rarity?: string;
  weight?: number;
  luckFactor?: number;
  minQty?: number;
  maxQty?: number;
}

// 礦石來源：基礎礦石 + 生效中限時活動注入的限定礦石（Phase S5）。
function oreDefs(): Record<string, OreDef> {
  return eventEngine.getEffectiveOreDefs();
}

// 依 luckBonus 調整後的權重抽一種礦石。
// luck 透過每種礦的 luckFactor 放大稀有礦的權重：weight * (1 + luckBonus * luckFactor)。
// 普通礦 luckFactor=0 不變，正規化後其相對占比會隨稀有礦變大而下降。
export function adjustedWeights(luckBonus = 0): Record<string, number> {
  const ores = oreDefs();
  const weights: Record<string, number> = {};
  for (const [key, def] of Object.entries(ores)) {
    const base = def.weight || 0;
    const factor = def.luckFactor || 0;
    weights[key] = base * (1 + luckBonus * factor);
  }
  return weights;
}

export function roll(luckBonus = 0): string | null {
  return weightedRandom(adjustedWeights(luckBonus));
}

// 決定掉落數量：[minQty, maxQty] 均勻分布後加 qtyBonus。
export function randQty(oreKey: string, qtyBonus = 0): number {
  const def: OreDef | undefined = oreDefs()[oreKey] || (mining.ores as Record<string, OreDef>)[oreKey];
  if (!def) return 1;
  const min = def.minQty ?? 1;
  const max = def.maxQty ?? min;
  const base = Math.floor(Math.random() * (max - min + 1)) + min;
  return base + (qtyBonus || 0);
}
