import { town, donation, boosterPerks } from "../../config";
import { resolvePerks } from "../mining/twitchPerks";
import { hasRole, type MemberLike } from "../../utils/memberRoles";

export interface Entitlement {
  label: string;
  value: number;
}

const TIER_LABEL: Record<string, string> = { tier1: "一級", tier2: "二級", tier3: "三級" };

/** 依身分組算每天的額外行動力。每次讀取時換算，不寫進 DB。 */
export function entitlementsOf(member: MemberLike): { total: number; parts: Entitlement[] } {
  const cfg = town.actionPoints.entitlements;
  const parts: Entitlement[] = [];

  if (hasRole(member, donation?.roleIds?.vipDonor)) parts.push({ label: "VIP", value: cfg.vip });
  if (hasRole(member, donation?.roleIds?.donor)) parts.push({ label: "贊助", value: cfg.donor });
  if (hasRole(member, boosterPerks?.roleId)) parts.push({ label: "伺服器加成", value: cfg.booster });

  const twitch = resolvePerks(member);
  if (twitch) {
    parts.push({
      label: `Twitch 訂閱${TIER_LABEL[twitch.tierKey]}`,
      value: cfg.twitch[twitch.tierKey],
    });
  }

  const sum = parts.reduce((s, p) => s + p.value, 0);
  return { total: Math.min(town.actionPoints.entitlementCap, sum), parts };
}
