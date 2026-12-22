// 武器 / 盾牌名稱與耐久警告文案的單一來源：地下城結算面板、深層樓層面板、
// 出戰面板、農地防禦戰結果都共用這裡，避免某條路徑忘了提示玩家裝備快壞。
import { dungeon } from "../../config";

/** 裝備的顯示欄位（dungeon.weapons / dungeon.shields 共用的那幾個 key） */
interface GearLabelDef {
  name?: string;
  emoji?: string;
}

const weapons = (dungeon?.weapons || {}) as Record<string, GearLabelDef>;
const shields = (dungeon?.shields || {}) as Record<string, GearLabelDef>;
const durabilityWarn = (dungeon?.durabilityWarn || {}) as {
  critical?: number;
  low?: number;
  lowBattles?: number;
};
const shieldDurability = (dungeon?.shieldDurability || {}) as {
  maxConsumePerBattle?: number;
  maxConsumePerMiniBoss?: number;
};

export function weaponLabel(key: string | null | undefined): string {
  const def = weapons[key as string] || {};
  return `${def.emoji || "👊"} ${def.name || key}`;
}

// 警告門檻要跟著「這場扣多少耐久」放大：深層樓層 / mini-BOSS 一場扣 4–5，
// 固定門檻（剩 5 才提醒）會讓高階武器一場就從安全值直接斷掉、玩家完全沒被提醒過。
export function warnThresholds(cost?: number): { critical: number; low: number } {
  const per = Math.max(1, cost || 1);
  return {
    critical: Math.max(durabilityWarn.critical ?? 0, per),
    low: Math.max(durabilityWarn.low ?? 0, per * (durabilityWarn.lowBattles ?? 3)),
  };
}

// 低於門檻時回警告文案，還很健康則回 null（由呼叫端印自己的中性行）。
// cost：這場戰鬥會扣掉的耐久（不給就用一般地下城的 1）。
export function weaponDurabilityWarnLine(
  weaponKey: string | null | undefined,
  after: number,
  cost = 1,
): string | null {
  const th = warnThresholds(cost);
  const label = weaponLabel(weaponKey);
  const per = Math.max(1, cost || 1);
  const costTail = per > 1 ? `（這場耐久 -${per}）` : "";
  if (after <= th.critical) {
    return `🚨 **武器快斷了！**\n${label} 只剩 **${after}** 次${costTail}，再戰就會斷裂退回赤手空拳。快去 \`/合成\` 一把新的、或到 \`/裝備\` 用礦石修復耐久！`;
  }
  if (after <= th.low) {
    return `⚠️ **武器耐久偏低**\n${label} 剩 **${after}** 次${costTail}，大約只夠再打 **${Math.floor(after / per)}** 場，建議先去 \`/合成\` 備一把、或到 \`/裝備\` 用礦石修復耐久。`;
  }
  return null;
}

export function shieldLabel(key: string | null | undefined): string {
  if (!key) return "—";
  const def = shields[key] || {};
  return `${def.emoji || "🛡️"} ${def.name || key}`;
}

// 盾牌不像武器會斷掉退回赤手，耐久歸零是「靜靜地不再格擋」——不提示玩家根本不會發現，
// 所以 0 要獨立講清楚。門檻同樣吃「一場最多扣幾次」（一般樓層 5、mini-BOSS 8）。
export function shieldDurabilityWarnLine(
  shieldKey: string | null | undefined,
  after: number,
  isMiniBoss = false,
): string | null {
  const per = isMiniBoss
    ? shieldDurability.maxConsumePerMiniBoss ?? shieldDurability.maxConsumePerBattle ?? 1
    : shieldDurability.maxConsumePerBattle ?? 1;
  const th = warnThresholds(per);
  const label = shieldLabel(shieldKey);
  if (after <= 0) {
    return `🛡️ **${label} 已破損失效！**\n耐久歸零，格擋與反傷全部停用（裝備還在，修好就能用）。到 \`/裝備\` 用礦石修復耐久。`;
  }
  if (after <= th.critical) {
    return `🚨 **盾牌快破了！**\n${label} 只剩 **${after}** 次，一場最多擋 ${per} 次，下一場就可能失效。到 \`/裝備\` 用礦石修復耐久！`;
  }
  if (after <= th.low) {
    return `⚠️ **盾耐久偏低**\n${label} 剩 **${after}** 次，大約只夠再擋 **${Math.floor(after / per)}** 場，建議先到 \`/裝備\` 修復耐久。`;
  }
  return null;
}

/**
 * 藥水階級的中文字（小 / 中 / 大）。體力藥水沒有 config 定義（只有 dungeon.staminaMax），
 * 所以表在這裡；原本 choiceEventService 與 commands/mining/dungeon 各抄了一份。
 */
const POTION_TIER_LABEL: Record<string, string> = { small: "小", medium: "中", large: "大" };

export function potionTierLabel(tier: string): string {
  return POTION_TIER_LABEL[tier] || tier;
}
