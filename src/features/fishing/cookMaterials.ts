// 烹飪材料名稱表（唯一一份）：魚、蔬菜、煤炭的中文標籤。
// command / view / button handler 全部共用，避免某一份漏更新而印出英文 id。

import { fishing } from "../../config";

export const COAL_EMOJI = "<:ore_coal:1509063448481366106>";

/** 有 emoji / 中文名的可顯示素材（魚或蔬菜） */
export interface LabeledDef {
  emoji?: string;
  name?: string;
}

export const VEGGIE_LABELS: Record<string, LabeledDef> = {
  carrot: { emoji: "🥕", name: "紅蘿蔔" },
  corn: { emoji: "🌽", name: "玉米" },
  strawberry: { emoji: "🍓", name: "草莓" },
  black_rose: { emoji: "🌹", name: "黑玫瑰" },
};

export function fishDef(key: string): LabeledDef {
  const defs: Record<string, LabeledDef> = fishing?.fish || {};
  return defs[key] || {};
}
export function veggieDef(key: string): LabeledDef {
  return VEGGIE_LABELS[key] || {};
}

export function fishLabel(key: string): string {
  const d = fishDef(key);
  return `${d.emoji || "🐟"} ${d.name || key}`;
}
export function veggieLabel(key: string): string {
  const d = veggieDef(key);
  return `${d.emoji || "🌱"} ${d.name || key}`;
}
export function coalLabel(): string {
  return `${COAL_EMOJI} 煤炭`;
}
