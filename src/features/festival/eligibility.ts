import type { Client } from "discord.js";
import { festival } from "../../config";
import { errCode } from "../../utils/errorInfo";
import type { MemberLike } from "../../utils/memberRoles";
import { checkServerTenure } from "../economy/eligibility";

const UNKNOWN_MEMBER = 10007;
const { minLevel } = festival.eligibility;

/** 領寶箱和檢舉都有實質影響，要擋臨時開的小號；參加活動本身不限 */
export async function isEligible(client: Client, guildId: string, userId: string, member: MemberLike): Promise<boolean> {
  if (!checkServerTenure(member).ok) return false;
  const doc = await client.userLevelsCollection.findOne({ userId, guildId }, { projection: { level: 1 } });
  return (doc?.level ?? 0) >= minLevel;
}

/** 發獎用。查詢失敗會往外丟，讓下一輪重試，不能當成沒資格 */
export async function filterEligible(client: Client, guildId: string, userIds: readonly string[]): Promise<string[]> {
  if (userIds.length === 0) return [];
  const guild = await client.guilds.fetch(guildId);
  const eligible: string[] = [];
  for (const userId of userIds) {
    const member = await guild.members.fetch(userId).catch((e: unknown) => {
      if (errCode(e) === UNKNOWN_MEMBER) return null;
      throw e;
    });
    if (await isEligible(client, guildId, userId, member)) eligible.push(userId);
  }
  return eligible;
}
