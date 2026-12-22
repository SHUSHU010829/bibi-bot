import { twitchPerks, twitchSync } from "../../config";
import { hasRole, type MemberLike } from "../../utils/memberRoles";

export type TwitchTierKey = "tier1" | "tier2" | "tier3";

// tier1 只有前四項，tier2 / tier3 才有後面那幾個（見 config/twitch_perks.json）。
export interface TwitchPerkTier {
  miningLuckBonus: number;
  dailyFreeMines: number;
  dailyFreeFishes: number;
  workCdReductionMs: number;
  staminaBonus?: number;
  depositSlotBonus?: number;
  auctionFeeRate?: number;
  exclusiveThemeId?: string;
  exclusiveColorRoleId?: string;
}

export type ResolvedTwitchPerks = TwitchPerkTier & { tierKey: TwitchTierKey };

// tier → 角色 ID 對照沿用 level.json 的 twitchSync.tierRoleIds（與訂閱倍率同一組角色）。
export function tierRoleIds(): Record<TwitchTierKey, string> {
  return twitchSync.tierRoleIds;
}

// 回傳 member 對應「最高」tier 的權益（含 tierKey）。非訂閱者或未啟用回 null。
export function resolvePerks(member: MemberLike): ResolvedTwitchPerks | null {
  if (!twitchPerks.enabled) return null;

  const roleIds = tierRoleIds();
  const tiers: Record<TwitchTierKey, TwitchPerkTier> = twitchPerks.tiers;
  for (const key of ["tier3", "tier2", "tier1"] as const) {
    if (hasRole(member, roleIds[key])) return { tierKey: key, ...tiers[key] };
  }
  return null;
}
