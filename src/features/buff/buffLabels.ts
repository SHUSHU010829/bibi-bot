// 所有 buff key 對應的中文顯示標籤與格式化方式。
// UI 一律走這裡查；嚴禁直接把 buff key 印到玩家看得到的訊息。

import { town } from "../../config";
import { isTownLive } from "../town/access";

export interface BuffMeta {
  label: string;
  unit: string;
}

const BUFF_META = {
  mining_qty_bonus: { label: "挖礦額外產出", unit: "+{v} 個" },
  deep_mining_luck_pct: { label: "深層礦脈幸運", unit: "+{v}%" },
  mining_luck_pct: { label: "挖礦幸運", unit: "+{vp}%" },
  mining_cooldown_pct: { label: "挖礦冷卻", unit: "-{v}%" },
  work_income_multiplier: { label: "打工金幣", unit: "×{vplus1}" },
  dungeon_stamina_max: { label: "地下城體力上限", unit: "+{v}" },
  dungeon_damage_pct: { label: "地下城傷害", unit: "+{v}%" },
  dungeon_legendary_drop_pct: { label: "地下城傳說掉率", unit: "+{v}%" },
  dungeon_def: { label: "地下城 DEF", unit: "+{v}" },
  dungeon_hp_max: { label: "地下城 HP 上限", unit: "+{v}" },
  crit_rate_pct: { label: "暴擊率", unit: "+{v}%" },
  boss_atk_pct: { label: "世界王攻擊", unit: "+{vp}%" },
  boss_damage_pct: { label: "世界王傷害", unit: "+{v}%" },
  boss_attack_limit_bonus: { label: "世界王每場攻擊次數", unit: "+{v}" },
  fishing_success_rate_pct: { label: "釣魚成功率", unit: "+{v}%" },
  fishing_cooldown_pct: { label: "釣魚冷卻", unit: "-{v}%" },
  farm_yield_count_bonus: { label: "農場額外產出", unit: "+{v} 個" },
  farm_yield_pct: { label: "農場收成", unit: "+{v}%" },
  ore_sell_price_pct: { label: "礦石賣價", unit: "+{v}%" },
  fish_sell_price_pct: { label: "魚類賣價", unit: "+{v}%" },
  work_income_pct: { label: "打工收入", unit: "+{v}%" },
  dungeon_coin_pct: { label: "地下城金幣", unit: "+{v}%" },
  xp_boost_pct: { label: "經驗值", unit: "+{v}%" },
  farm_growth_reduction_pct: { label: "農作成長時間", unit: "-{v}%" },
  harvest_coin_pct: { label: "收成金幣", unit: "+{v}%" },
  cooking_crit_pct: { label: "烹飪美味暴擊", unit: "+{v}%" },
  farm_low_tier_extra_count: { label: "低階作物額外產出", unit: "+{v} 個（限紅蘿蔔/玉米）" },
  equipment_max_durability_pct: { label: "裝備耐久上限", unit: "+{v}%" },
  equipment_repair_discount_pct: { label: "裝備修復材料", unit: "-{v}%（鎬/劍/盾/釣竿）" },
  combat_durability_save_pct: { label: "戰鬥耐久節省", unit: "+{v}%（武器/盾）" },
} satisfies Record<string, BuffMeta>;

/** 有中文標籤的 buff key。config 的 buffs[].type 若不在此列，UI 會原樣印出 key（見 CLAUDE.md UX 檢查 #9） */
export type BuffKey = keyof typeof BUFF_META;

// 傳進來的 key 來自 DB / config，不保證在表內，所以查表結果一律當可能 undefined。
const metaOf = (key: string): BuffMeta | undefined =>
  (BUFF_META as Record<string, BuffMeta | undefined>)[key];

export const labelOf = (key: string): string => metaOf(key)?.label || key;

// value 的單位語意：
//   - *_pct 整數百分比 → "+5%" / "-10%"
//   - mining_luck_pct / boss_atk_pct 是小數（0.05）→ 轉成 "+5%"
//   - work_income_multiplier 0.1 → "×1.1"
export const formatValue = (key: string, value: number): string => {
  const meta = metaOf(key);
  if (!meta) return String(value);
  return meta.unit
    .replace("{vp}", String(Math.round((value || 0) * 100)))
    .replace("{vplus1}", (1 + (value || 0)).toFixed(2))
    .replace("{v}", String(value));
};

export const formatBuff = (key: string, value: number): string =>
  `${labelOf(key)} ${formatValue(key, value)}`;

// 鎮上沒有冷卻，冷卻類加成依來源換成不同效果，顯示要跟著來源走。
const TOWN_PLACE: Record<string, string> = { mining_cooldown_pct: "礦坑", fishing_cooldown_pct: "水域" };
const townPlaceOf = (key: string): string | undefined => (isTownLive() ? TOWN_PLACE[key] : undefined);

/** 公會建築等級在鎮上對應的收穫加成（%） */
export const buildingYieldPct = (level: number): number => {
  const table = town.sortie.guildBuildingYield;
  return Math.round((table[Math.max(0, Math.min(level, table.length - 1))] ?? 0) * 100);
};

export const formatBuildingBuff = (key: string, value: number, level: number): string => {
  const place = townPlaceOf(key);
  return place ? `${place}出勤收穫 +${buildingYieldPct(level)}%` : formatBuff(key, value);
};

export const formatWorldEventBuff = (key: string, value: number): string => {
  const place = townPlaceOf(key);
  return place ? `${place}出勤風險降一級` : formatBuff(key, value);
};

export const formatBanquetBuff = (key: string, value: number): string =>
  key === "fishing_cooldown_pct" && isTownLive() ? `水域出勤收穫 +${value}%` : formatBuff(key, value);

export { BUFF_META };
