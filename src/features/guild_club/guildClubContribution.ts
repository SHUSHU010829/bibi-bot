import "colors";
import { DateTime } from "luxon";
import type { Client } from "discord.js";
import type { WithId } from "mongodb";
import { guildClub } from "../../config";
import type { GuildClubContribution } from "../../types/db";

const tz = (): string => guildClub?.resetTimezone || "Asia/Taipei";

export const currentWeekKey = (): string =>
  DateTime.now().setZone(tz()).toFormat("kkkk-'W'WW");

// 累加單筆貢獻；跨週時自動把 weekly 歸零後再加。
export async function addContribution(
  client: Client,
  {
    userId,
    guildId,
    guildClubId,
    amount,
  }: {
    userId: string;
    guildId: string;
    guildClubId: string;
    amount: number;
  },
): Promise<GuildClubContribution | null> {
  if (!client?.guildClubContributionsCollection) return null;
  if (!Number.isFinite(amount) || amount <= 0) return null;
  const weekKey = currentWeekKey();
  const now = new Date();

  const existing = await client.guildClubContributionsCollection
    .findOne({ userId, guildId })
    .catch(() => null);

  if (!existing) {
    const doc: GuildClubContribution = {
      userId,
      guildId,
      guild_club_id: guildClubId,
      totalContribution: amount,
      weeklyContribution: amount,
      weekKey,
      lastBossAt: now,
      updatedAt: now,
    };
    await client.guildClubContributionsCollection
      .insertOne(doc)
      .catch(() => null);
    return doc;
  }

  const sameWeek = existing.weekKey === weekKey;
  const sameClub = existing.guild_club_id === guildClubId;
  await client.guildClubContributionsCollection
    .updateOne(
      { userId, guildId },
      {
        $set: {
          guild_club_id: guildClubId,
          weekKey,
          lastBossAt: now,
          updatedAt: now,
          weeklyContribution:
            sameWeek && sameClub
              ? (existing.weeklyContribution || 0) + amount
              : amount,
        },
        $inc: { totalContribution: amount },
      },
    )
    .catch(() => null);
  return null;
}

// 本週公會內 BOSS 貢獻 Top N（只算本週 weekKey 的紀錄）。
export async function getWeeklyTop(
  client: Client,
  guildClubId: string,
  limit = 5,
): Promise<WithId<GuildClubContribution>[]> {
  if (!client?.guildClubContributionsCollection) return [];
  const weekKey = currentWeekKey();
  return client.guildClubContributionsCollection
    .find({ guild_club_id: guildClubId, weekKey })
    .sort({ weeklyContribution: -1 })
    .limit(limit)
    .toArray()
    .catch(() => []);
}
