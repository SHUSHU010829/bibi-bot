import { town } from "../../../config";
import type { GearKey } from "../../../types/db";

const pct = (v: number) => `${Math.round(v * 100)}%`;
const food = town.expedition.food;
const kit = town.expedition.kitReduce;

export const GEAR: Record<GearKey, { name: string; emoji: string; effect: string }> = {
  bento: { name: "遠征便當", emoji: "🍱", effect: `怪物弱 ${pct(food.bento)}` },
  fine: { name: "加強便當", emoji: "🍲", effect: `怪物弱 ${pct(food.fine)}` },
  ration: { name: "乾糧", emoji: "🥖", effect: `怪物弱 ${pct(food.ration)}` },
  kit: { name: "遠征工具", emoji: "🧰", effect: `路況加成少 ${pct(kit.kit)}` },
  toolbox: { name: "簡易工具箱", emoji: "🪛", effect: `路況加成少 ${pct(kit.toolbox)}` },
};

export const FOOD_KEYS: GearKey[] = ["bento", "fine", "ration"];
export const KIT_KEYS: GearKey[] = ["kit", "toolbox"];

export const gearLabel = (key: GearKey) => `${GEAR[key].emoji} ${GEAR[key].name}`;

/** 庫存一行字，只列有的 */
export function gearLine(gear: Partial<Record<GearKey, number>>): string {
  const owned = (Object.keys(GEAR) as GearKey[]).filter((k) => (gear[k] || 0) > 0);
  return owned.length ? owned.map((k) => `${gearLabel(k)} ×${gear[k]}`).join("　") : "沒有遠征道具";
}
