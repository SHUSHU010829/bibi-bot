import type { Client } from "discord.js";
import { errCode } from "../../utils/errorInfo";

/** 某件事整個檔期只做一次（公告、發獎）。回傳 true 代表這次搶到 */
export async function claimOnce(client: Client, season: string, phase: string, occurrence = 0): Promise<boolean> {
  try {
    await client.eventAnnouncementsCollection.insertOne({
      eventId: season,
      phase,
      occurrence,
      createdAt: new Date(),
    });
    return true;
  } catch (e) {
    if (errCode(e) === 11000) return false;
    throw e;
  }
}

export async function isClaimed(client: Client, season: string, phase: string, occurrence = 0): Promise<boolean> {
  return (await client.eventAnnouncementsCollection.findOne({ eventId: season, phase, occurrence })) !== null;
}
