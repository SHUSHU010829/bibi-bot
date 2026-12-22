import { coinSystem } from "../../config";
import { hasRole, hasRoleCache, type MemberLike } from "../../utils/memberRoles";

export interface CoinBonus {
  multiplier: number;
  name: string | null;
}

// 每次回新物件而不是共用一個常數：呼叫端拿到的結果會被塞進 summary / view，
// 共用同一顆會讓任何一處的改寫污染其他人。
const noBonus = (): CoinBonus => ({ multiplier: 1, name: null });

// appliesTo 為空 = 不限 source；帶了 source 才過濾。
const appliesToSource = (appliesTo: string[] | undefined, source?: string): boolean =>
  !Array.isArray(appliesTo) || appliesTo.length === 0 || !source || appliesTo.includes(source);

export const getCoinTwitchSubBonus = (member: MemberLike, source?: string): CoinBonus => {
  const cfg = coinSystem?.twitchSubBonus;
  if (!cfg?.enabled) return noBonus();
  if (!hasRoleCache(member)) return noBonus();
  if (!appliesToSource(cfg.appliesTo, source)) return noBonus();

  let best: { roleId: string; name: string; multiplier: number } | null = null;
  for (const t of cfg.tiers || []) {
    if (!t?.roleId || !t?.multiplier || t.multiplier <= 1) continue;
    if (!hasRole(member, t.roleId)) continue;
    if (!best || t.multiplier > best.multiplier) best = t;
  }

  if (!best) return noBonus();
  return { multiplier: best.multiplier, name: best.name || "Twitch 訂閱" };
};

export const getCoinServerBoostBonus = (member: MemberLike, source?: string): CoinBonus => {
  const cfg = coinSystem?.serverBoostBonus;
  if (!cfg?.enabled) return noBonus();
  if (!cfg?.roleId || !cfg?.multiplier || cfg.multiplier <= 1) return noBonus();
  if (!hasRoleCache(member)) return noBonus();
  if (!appliesToSource(cfg.appliesTo, source)) return noBonus();

  if (!hasRole(member, cfg.roleId)) return noBonus();
  return { multiplier: cfg.multiplier, name: cfg.name || "伺服器加成" };
};
