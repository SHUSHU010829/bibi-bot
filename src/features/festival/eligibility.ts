import type { Client } from "discord.js";
import { festival } from "../../config";
import { errCode, errMessage } from "../../utils/errorInfo";
import logger = require("../../utils/logger");
import type { MemberLike } from "../../utils/memberRoles";
import { checkServerTenure } from "../economy/eligibility";

// Unknown Member（已退出伺服器）、Unknown User（帳號不存在）
const GONE_CODES = [10007, 10013];
const { minLevel } = festival.eligibility;

/** 領寶箱和檢舉都有實質影響，要擋臨時開的小號；參加活動本身不限 */
export async function isEligible(client: Client, guildId: string, userId: string, member: MemberLike): Promise<boolean> {
  if (!checkServerTenure(member).ok) return false;
  const doc = await client.userLevelsCollection.findOne({ userId, guildId }, { projection: { level: 1 } });
  return (doc?.level ?? 0) >= minLevel;
}

export interface EligibilityReport {
  eligible: string[];
  ineligible: string[];
  /** 這次查不到，不能當成沒資格，要再試 */
  unknown: string[];
}

/** 發獎用。逐人查，一個人查不到不會拖住其他人 */
export async function sortEligible(
  client: Client,
  guildId: string,
  userIds: readonly string[],
): Promise<EligibilityReport> {
  const report: EligibilityReport = { eligible: [], ineligible: [], unknown: [] };
  if (userIds.length === 0) return report;
  const guild = await client.guilds.fetch(guildId);
  for (const userId of userIds) {
    try {
      const member = await guild.members.fetch(userId).catch((e: unknown) => {
        if (GONE_CODES.includes(Number(errCode(e)))) return null;
        throw e;
      });
      const ok = await isEligible(client, guildId, userId, member);
      (ok ? report.eligible : report.ineligible).push(userId);
    } catch (e) {
      logger.warn(`[FESTIVAL] 查不到領獎資格 user=${userId}：${errMessage(e)}`);
      report.unknown.push(userId);
    }
  }
  return report;
}
