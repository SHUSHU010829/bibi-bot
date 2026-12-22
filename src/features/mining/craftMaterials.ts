// 合成材料的單一真實來源：持有量查詢 + 中文標籤。
// /合成、工坊合成分頁、按鈕 handler 一律走這裡，避免各自維護而分岔
// （例：碎片持有量讀錯欄位、錯誤訊息印出英文 id）。

import { mining, craft, fishing } from "../../config";
import type { MiningProfile } from "../../types/db";

/** 材料定義最低限度的共同形狀：合成材料、魚、礦石三邊都有 name / emoji */
export interface MaterialDef {
  name: string;
  emoji: string;
  [key: string]: unknown;
}

type SpecialMatKey =
  | "legendary_fragment"
  | "broken_net_fragment"
  | "broken_trap_fragment"
  | "treasure_map_fragment";

type SpecialMatField =
  | "legendary_fragments"
  | "broken_net_fragments"
  | "broken_trap_fragments"
  | "treasure_map_fragments";

// 特殊材料走 profile 獨立欄位，不在 backpack 內。
export const SPECIAL_MAT_FIELDS: Record<SpecialMatKey, SpecialMatField> = {
  legendary_fragment: "legendary_fragments",
  broken_net_fragment: "broken_net_fragments",
  broken_trap_fragment: "broken_trap_fragments",
  treasure_map_fragment: "treasure_map_fragments",
};

function specialField(mat: string): SpecialMatField | undefined {
  return SPECIAL_MAT_FIELDS[mat as SpecialMatKey];
}

export function isFishMaterial(mat: string): boolean {
  return !!(fishing?.fish && (fishing.fish as Record<string, unknown>)[mat]);
}

// 玩家目前持有某材料的數量（特殊材料走獨立欄位、魚走 fish_bag、其餘走 backpack）。
export function ownedMaterial(profile: MiningProfile, mat: string): number {
  const field = specialField(mat);
  if (field) return profile[field] || 0;
  if (isFishMaterial(mat)) return (profile.fish_bag || {})[mat as keyof MiningProfile["fish_bag"]] || 0;
  return (profile.backpack || {})[mat] || 0;
}

// 材料定義（含 name / emoji）：特殊材料 → 魚 → 礦石。
export function materialDef(mat: string): MaterialDef | null {
  const special = (craft.materials as Record<string, MaterialDef> | undefined)?.[mat];
  if (special) return special;
  if (isFishMaterial(mat)) return (fishing.fish as Record<string, MaterialDef>)[mat];
  return (
    (mining.ores as Record<string, MaterialDef>)[mat] ||
    (mining.specialOres as Record<string, MaterialDef> | undefined)?.[mat] ||
    null
  );
}

// 中文材料標籤；帶 qty 時附 ×N。永遠不會印出原始 snake_case id。
export function materialLabel(mat: string, qty?: number | null): string {
  const def = materialDef(mat);
  const emoji = def?.emoji || (isFishMaterial(mat) ? "🐟" : "⛏️");
  const name = def?.name || mat;
  const base = `${emoji} ${name}`.trim();
  return qty == null ? base : `${base} ×${qty}`;
}
