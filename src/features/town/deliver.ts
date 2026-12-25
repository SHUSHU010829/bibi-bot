// 把一批收穫放進背包。放不下的礦石另外回報，由呼叫端決定怎麼折現。
import { mining } from "../../config";
import type { MiningProfile } from "../../types/db";
import { backpackCapacity, backpackUsed, ORE_KEYS } from "../mining/miningProfile";
import { priceOf } from "../mining/overflowConfirm";

export function capItems(profile: MiningProfile, items: Record<string, number>) {
  const inc: Record<string, number> = {};
  const overflowByOre: Record<string, number> = {};
  const granted: Record<string, number> = {};
  let space = Math.max(0, backpackCapacity(profile, mining) - backpackUsed(profile));

  for (const [field, qty] of Object.entries(items)) {
    const [bag, key] = field.split(".");
    let take = qty;
    if (bag === "backpack" && ORE_KEYS.includes(key)) {
      take = Math.min(qty, space);
      space -= take;
      if (qty > take) overflowByOre[key] = priceOf(key) * (qty - take);
      if (take > 0) inc[`lifetime_ore.${key}`] = take;
    }
    if (take > 0) {
      inc[field] = take;
      granted[field] = take;
    }
  }
  return { inc, overflowByOre, granted };
}
