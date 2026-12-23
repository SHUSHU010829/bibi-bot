import type { User } from "discord.js";
import type { MemberLike } from "../../utils/memberRoles";
import { coinSystem, welfareSystem } from "../../config";

const DAY_MS = 24 * 60 * 60 * 1000;

const getMinServerTenureDays = (): number =>
  coinSystem?.eligibility?.minServerTenureDays ?? 7;

const getMinAccountAgeDays = (): number =>
  welfareSystem?.minAccountAgeDays ?? 30;

/**
 * 入伺 / 帳號年資檢查結果。no_join_data、no_account_data 查不到時間，所以沒有 eligibleEpoch。
 */
export type EligibilityResult =
  | { ok: true }
  | {
      ok: false;
      reason: "no_join_data" | "no_account_data";
      minDays: number;
      remainingDays: number;
      message: string;
    }
  | {
      ok: false;
      reason: "server_tenure" | "account_age";
      minDays: number;
      remainingDays: number;
      eligibleEpoch: number;
      message: string;
    };

/**
 * 成員快取沒命中時 interaction.member 是 APIInteractionGuildMember：
 * 沒有 joinedTimestamp，入伺時間在 joined_at（ISO 字串）。
 */
const joinedTimestampOf = (member: MemberLike): number | null => {
  if (!member) return null;
  if ("joinedTimestamp" in member) return member.joinedTimestamp;
  return member.joined_at ? Date.parse(member.joined_at) : null;
};

export const checkServerTenure = (member: MemberLike): EligibilityResult => {
  const minDays = getMinServerTenureDays();
  if (!minDays || minDays <= 0) return { ok: true };
  const joinedAt = joinedTimestampOf(member);
  if (!joinedAt) {
    return {
      ok: false,
      reason: "no_join_data",
      minDays,
      remainingDays: minDays,
      message: `🕒 找不到你的入伺時間，請稍後再試。`,
    };
  }
  const ageDays = (Date.now() - joinedAt) / DAY_MS;
  if (ageDays >= minDays) return { ok: true };
  const eligibleEpoch = Math.floor((joinedAt + minDays * DAY_MS) / 1000);
  return {
    ok: false,
    reason: "server_tenure",
    minDays,
    remainingDays: minDays - ageDays,
    eligibleEpoch,
    message:
      `🕒 加入伺服器需滿 **${minDays}** 天才能使用金幣系統。\n` +
      `可使用時間：<t:${eligibleEpoch}:R>（<t:${eligibleEpoch}:f>）`,
  };
};

export const checkAccountAge = (
  user: Pick<User, "createdTimestamp"> | null | undefined,
): EligibilityResult => {
  const minDays = getMinAccountAgeDays();
  if (!minDays || minDays <= 0) return { ok: true };
  const createdAt = user?.createdTimestamp;
  if (!createdAt) {
    return {
      ok: false,
      reason: "no_account_data",
      minDays,
      remainingDays: minDays,
      message: `🕒 找不到你的帳號建立時間，請稍後再試。`,
    };
  }
  const ageDays = (Date.now() - createdAt) / DAY_MS;
  if (ageDays >= minDays) return { ok: true };
  const eligibleEpoch = Math.floor((createdAt + minDays * DAY_MS) / 1000);
  return {
    ok: false,
    reason: "account_age",
    minDays,
    remainingDays: minDays - ageDays,
    eligibleEpoch,
    message:
      `🕒 Discord 帳號需建立滿 **${minDays}** 天才能領取救濟金。\n` +
      `可領取時間：<t:${eligibleEpoch}:R>（<t:${eligibleEpoch}:f>）`,
  };
};
