import { coinSystem } from "../../config";
import { hasRole, hasRoleCache, type MemberLike } from "../../utils/memberRoles";

/** 倍率來源：multiplier 為 1 代表沒有命中任何加成，name 才會是 null */
export interface CoinBonus {
  multiplier: number;
  name: string | null;
}

const NO_BONUS: CoinBonus = { multiplier: 1, name: null };

export const getCoinTwitchSubBonus = (member: MemberLike, source?: string): CoinBonus => {
  const cfg = coinSystem?.twitchSubBonus;
  if (!cfg?.enabled) return { ...NO_BONUS };
  if (!hasRoleCache(member)) return { ...NO_BONUS };

  if (Array.isArray(cfg.appliesTo) && cfg.appliesTo.length > 0 && source) {
    if (!cfg.appliesTo.includes(source)) return { ...NO_BONUS };
  }

  const tiers = Array.isArray(cfg.tiers) ? cfg.tiers : [];
  let best: (typeof tiers)[number] | null = null;
  for (const t of tiers) {
    if (!t?.roleId || !t?.multiplier || t.multiplier <= 1) continue;
    if (!hasRole(member, t.roleId)) continue;
    if (!best || t.multiplier > best.multiplier) best = t;
  }

  if (!best) return { ...NO_BONUS };
  return { multiplier: best.multiplier, name: best.name || "Twitch 訂閱" };
};

export const getCoinServerBoostBonus = (member: MemberLike, source?: string): CoinBonus => {
  const cfg = coinSystem?.serverBoostBonus;
  if (!cfg?.enabled) return { ...NO_BONUS };
  if (!cfg?.roleId || !cfg?.multiplier || cfg.multiplier <= 1) {
    return { ...NO_BONUS };
  }
  if (!hasRoleCache(member)) return { ...NO_BONUS };

  if (Array.isArray(cfg.appliesTo) && cfg.appliesTo.length > 0 && source) {
    if (!cfg.appliesTo.includes(source)) return { ...NO_BONUS };
  }

  if (!hasRole(member, cfg.roleId)) return { ...NO_BONUS };
  return { multiplier: cfg.multiplier, name: cfg.name || "伺服器加成" };
};
