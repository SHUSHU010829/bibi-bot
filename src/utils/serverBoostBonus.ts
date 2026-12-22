import { levelSystem } from "../config";
import type { SubBonus } from "./twitchSubBonus";
import { hasRole, hasRoleCache } from "./memberRoles";
import type { MemberLike } from "./memberRoles";

/** source 只在 config 有限定 appliesTo 時才會縮小適用範圍；不給就一律套用。 */
export const getServerBoostBonus = (
  member?: MemberLike,
  source?: string,
): SubBonus => {
  const cfg = levelSystem?.serverBoostBonus;
  if (!cfg?.enabled) return { multiplier: 1, name: null };
  if (!cfg?.roleId || !cfg?.multiplier || cfg.multiplier <= 1) {
    return { multiplier: 1, name: null };
  }
  if (!hasRoleCache(member)) return { multiplier: 1, name: null };

  if (Array.isArray(cfg.appliesTo) && cfg.appliesTo.length > 0 && source) {
    if (!cfg.appliesTo.includes(source)) return { multiplier: 1, name: null };
  }

  if (!hasRole(member, cfg.roleId)) return { multiplier: 1, name: null };
  return { multiplier: cfg.multiplier, name: cfg.name || "伺服器加成" };
};
