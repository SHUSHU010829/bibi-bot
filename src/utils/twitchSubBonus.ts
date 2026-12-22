import { levelSystem } from "../config";
import { hasRole, hasRoleCache } from "./memberRoles";
import type { MemberLike } from "./memberRoles";

export interface SubBonus {
  multiplier: number;
  name: string | null;
}

/** source 只在 config 有限定 appliesTo 時才會縮小適用範圍；不給就一律套用。 */
export const getTwitchSubBonus = (
  member?: MemberLike,
  source?: string,
): SubBonus => {
  const cfg = levelSystem?.twitchSubBonus;
  if (!cfg?.enabled) return { multiplier: 1, name: null };
  if (!hasRoleCache(member)) return { multiplier: 1, name: null };

  if (Array.isArray(cfg.appliesTo) && cfg.appliesTo.length > 0 && source) {
    if (!cfg.appliesTo.includes(source)) return { multiplier: 1, name: null };
  }

  const tiers = Array.isArray(cfg.tiers) ? cfg.tiers : [];
  let best: (typeof tiers)[number] | null = null;
  for (const t of tiers) {
    if (!t?.roleId || !t?.multiplier || t.multiplier <= 1) continue;
    if (!hasRole(member, t.roleId)) continue;
    if (!best || t.multiplier > best.multiplier) best = t;
  }

  if (!best) return { multiplier: 1, name: null };
  return { multiplier: best.multiplier, name: best.name || "Twitch 訂閱" };
};
