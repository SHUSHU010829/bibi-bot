// haul 欄位路徑 → 玩家看得懂的名稱。任何露出物品的地方都走這裡。
import { farming } from "../../../config";
import { oreLabel } from "../../mining/oreLabel";
import { materialLabel } from "../../mining/craftMaterials";
import { fishLabel } from "./gather";

interface Named {
  name?: string;
  emoji?: string;
  seedKey?: string;
  key?: string;
}

export function seedLabel(seedKey: string): string {
  const crop = Object.values(farming.crops as unknown as Record<string, Named>).find(
    (c) => c.seedKey === seedKey,
  );
  return crop ? `${crop.emoji || "🌱"} ${crop.name}種子` : "🌱 神秘種子";
}

const SPECIAL: Record<string, () => string> = {
  legendary_fragments: () => materialLabel("legendary_fragment"),
  broken_net_fragments: () => materialLabel("broken_net_fragment"),
  broken_trap_fragments: () => materialLabel("broken_trap_fragment"),
  treasure_map_fragments: () => materialLabel("treasure_map_fragment"),
  luck_potion_uses: () => "🧪 幸運藥水",
};

export function fieldLabel(field: string): string {
  const [bag, key] = field.split(".");
  if (!key) return SPECIAL[field]?.() ?? "✨ 神秘物品";
  if (bag === "fish_bag") return fishLabel(key);
  if (bag === "seed_bag") return seedLabel(key);
  const farmMaterial = (farming.fertilizers as unknown as Record<string, Named | undefined>)[key];
  if (farmMaterial?.name) return `${farmMaterial.emoji || "✨"} ${farmMaterial.name}`;
  return oreLabel(key);
}
