import { mining } from "../../config";
import eventEngine = require("../event/eventEngine");

interface OreDefLike {
  emoji?: string;
  name?: string;
}

/**
 * 礦石的中文顯示名（CLAUDE.md UX 檢查 #9：玩家看得到的字串一律中文）。
 *
 * 查表順序涵蓋三種來源：活動限定礦（eventEngine）→ 一般礦 → 特殊礦（石頭碎片）。
 * 這份原本在 mine / dungeon / encounterService / handleStoneAppraisal 各複製一份、
 * 而且每份查的來源都不一樣，所以同一顆礦在不同畫面有的印中文、有的印 snake_case key。
 */
export function oreLabel(oreKey: string | null | undefined): string {
  if (!oreKey) return "⛏️ 未知礦物";
  const ores = mining?.ores as Record<string, OreDefLike> | undefined;
  const specialOres = mining?.specialOres as Record<string, OreDefLike> | undefined;
  const def: OreDefLike =
    eventEngine.resolveOreDef(oreKey) || ores?.[oreKey] || specialOres?.[oreKey] || {};
  return `${def.emoji || "⛏️"} ${def.name || oreKey}`;
}
