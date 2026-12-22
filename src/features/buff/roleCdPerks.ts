import { boosterPerks, donation } from "../../config";
import { hasRole, type MemberLike } from "../../utils/memberRoles";

// 身分組類的冷卻固定減免（贊助身分組 + 伺服器加成）。
// 挖礦 / 釣魚共用同一份判定，避免兩邊各寫一份規則而其中一份漏更新。
export type CdKind = "mine" | "fish";

const CFG_KEY = { mine: "miningCdReductionMs", fish: "fishingCdReductionMs" } as const;

// 贊助：VIP 優先，取單一最高檔，不與一般贊助疊加。
export function donationCdMs(kind: CdKind, member: MemberLike): number {
  const cfg = donation[CFG_KEY[kind]];
  const ids = donation.roleIds;
  if (hasRole(member, ids.vipDonor)) return cfg.vipDonor;
  if (hasRole(member, ids.donor)) return cfg.donor;
  return 0;
}

// 伺服器加成（Booster）：單一身分組，與贊助各自獨立、可疊加。
export function boosterCdMs(kind: CdKind, member: MemberLike): number {
  if (!boosterPerks.enabled) return 0;
  if (!hasRole(member, boosterPerks.roleId)) return 0;
  return boosterPerks[CFG_KEY[kind]];
}

export const roleCdMs = (kind: CdKind, member: MemberLike): number =>
  donationCdMs(kind, member) + boosterCdMs(kind, member);
