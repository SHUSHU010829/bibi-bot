import { DateTime } from "luxon";
import type { Client } from "discord.js";
import type { WithId } from "mongodb";
import { guildClub } from "../../config";
import * as service from "./guildClubService";
import { fields } from "../../types/mongo";
import logger = require("../../utils/logger");
import type {
  GuildClub,
  GuildClubMember,
  GuildClubRole,
} from "../../types/db";
import { isTownLive } from "../town/access";

/** config/guild_club.json 的 weeklyQuests[] */
export interface WeeklyQuestDef {
  id: string;
  name: string;
  description: string;
  /** 進度要從哪個 collection 聚合 */
  source: string;
  target: number;
  reward: number;
}

export type QuestState = "claimed" | "ready" | "in_progress";

export interface QuestItem extends WeeklyQuestDef {
  /** 夾在 target 之內的進度，供顯示 */
  progress: number;
  /** 未夾的實際筆數 */
  rawProgress: number;
  completed: boolean;
  claimed: boolean;
  state: QuestState;
}

const tz = (): string => guildClub?.resetTimezone || "Asia/Taipei";

export const currentPeriod = (): string =>
  DateTime.now().setZone(tz()).toFormat("kkkk-'W'WW");

export const weekStartDate = (): Date =>
  DateTime.now().setZone(tz()).startOf("week").toJSDate();

export const aggregateProgress = async (
  client: Client,
  source: string,
  memberIds: string[],
  guildId: string,
  weekStart: Date,
): Promise<number> => {
  if (!memberIds.length) return 0;
  if (source === "mineLogs") {
    return client.mineLogsCollection.countDocuments({
      guild_id: guildId,
      user_id: { $in: memberIds },
      ts: { $gte: weekStart },
    });
  }
  if (source === "dungeonLogs") {
    return client.coinTransactionsCollection.countDocuments({
      guildId,
      userId: { $in: memberIds },
      source: "dungeon",
      createdAt: { $gte: weekStart },
    });
  }
  if (source === "casinoLogs") {
    return client.coinTransactionsCollection.countDocuments({
      guildId,
      userId: { $in: memberIds },
      source: "bet",
      createdAt: { $gte: weekStart },
    });
  }
  return 0;
};

type QuestStatus =
  | {
      ok: true;
      club: WithId<GuildClub>;
      membership: WithId<GuildClubMember>;
      isLeader: boolean;
      role: GuildClubRole;
      period: string;
      weekStart: Date;
      memberCount: number;
      items: QuestItem[];
    }
  | { ok: false; reason: "not_in_club" }
  | { ok: false; reason: "club_missing" };

export const getQuestStatus = async (
  client: Client,
  { userId, guildId }: { userId: string; guildId: string },
): Promise<QuestStatus> => {
  const m = await service.getMembership(client, userId, guildId);
  if (!m) return { ok: false, reason: "not_in_club" };
  const found = await service.getClubById(client, m.guild_club_id);
  if (!found) return { ok: false, reason: "club_missing" };
  const club = await service.settleLockedTreasury(client, found);

  const members = await service.listMembers(client, club.guild_club_id);
  const memberIds = members.map((x) => x.userId);
  const weekStart = weekStartDate();
  const period = currentPeriod();

  // 開放逼逼鎮後，公會任務不再要求賭場局數
  const quests: WeeklyQuestDef[] = (guildClub?.weeklyQuests || []).filter(
    (q) => !(isTownLive() && q.source === "casinoLogs"),
  );
  const claims = await client.guildClubQuestClaimsCollection
    .find({ guild_club_id: club.guild_club_id, period })
    .toArray();
  const claimedSet = new Set(claims.map((c) => c.questId));

  const items = await Promise.all(
    quests.map(async (q): Promise<QuestItem> => {
      const progress = await aggregateProgress(
        client,
        q.source,
        memberIds,
        guildId,
        weekStart,
      );
      const claimed = claimedSet.has(q.id);
      const completed = progress >= q.target;
      return {
        ...q,
        progress: Math.min(progress, q.target),
        rawProgress: progress,
        completed,
        claimed,
        state: claimed ? "claimed" : completed ? "ready" : "in_progress",
      };
    }),
  );

  return {
    ok: true,
    club,
    membership: m,
    isLeader: m.role === "leader" || m.role === "vice_leader",
    role: m.role,
    period,
    weekStart,
    memberCount: memberIds.length,
    items,
  };
};

type ClaimResult =
  | {
      ok: true;
      club: GuildClub;
      claimed: QuestItem[];
      totalReward: number;
      levelUp: service.LevelUp | null;
    }
  | Exclude<QuestStatus, { ok: true }>
  | { ok: false; reason: "not_leader" }
  | { ok: false; reason: "nothing_to_claim"; items: QuestItem[] }
  | { ok: false; reason: "all_claimed_by_other" };

export const claimAllReady = async (
  client: Client,
  { userId, guildId }: { userId: string; guildId: string },
): Promise<ClaimResult> => {
  const status = await getQuestStatus(client, { userId, guildId });
  if (!status.ok) return status;
  if (!status.isLeader) return { ok: false, reason: "not_leader" };

  const ready = status.items.filter((i) => i.state === "ready");
  if (ready.length === 0)
    return { ok: false, reason: "nothing_to_claim", items: status.items };

  const period = status.period;
  const now = new Date();
  const claimed: QuestItem[] = [];

  for (const q of ready) {
    try {
      await client.guildClubQuestClaimsCollection.insertOne({
        guild_club_id: status.club.guild_club_id,
        questId: q.id,
        period,
        claimedAt: now,
        amount: q.reward,
      });
      claimed.push(q);
    } catch (e) {
      if ((e as { code?: number })?.code === 11000) continue;
      logger.error(
        `[GUILD_QUEST] claim insert error: ${(e as Error).message}`);
    }
  }

  if (claimed.length === 0) return { ok: false, reason: "all_claimed_by_other" };

  // 任務獎勵進「鎖定金庫」：累積（升級判定）馬上入帳，但解散可分配池要等
  // questRewardLockHours 後才解鎖，避免任務金被即時 disband 洗走。
  const totalReward = claimed.reduce((s, q) => s + q.reward, 0);
  const lockMs = service.hoursToMs(
    service.antiLaunderingCfg().questRewardLockHours,
  );
  const unlocksAt = new Date(now.getTime() + (lockMs || 0));
  const lockEntry = {
    amount: totalReward,
    unlocksAt,
    source: "quest_reward",
    period,
    questIds: claimed.map((q) => q.id),
  };

  const updatedDoc = await client.guildsClubCollection.findOneAndUpdate(
    { guild_club_id: status.club.guild_club_id, disbanded_at: null },
    {
      $inc: { treasury: totalReward, treasury_locked: totalReward },
      $push: { locked_entries: lockEntry },
      $set: fields<GuildClub>({ updated_at: now }),
    },
    { returnDocument: "after" },
  );

  await client.guildClubLogsCollection.insertOne({
    guild_club_id: status.club.guild_club_id,
    user_id: null,
    amount: totalReward,
    source: "quest_reward",
    meta: {
      questIds: claimed.map((q) => q.id),
      period,
      unlocksAt,
      lockHours: service.antiLaunderingCfg().questRewardLockHours || 0,
    },
    createdAt: now,
  });

  let levelUp: service.LevelUp | null = null;
  if (updatedDoc) {
    const oldTreasury = (updatedDoc.treasury || 0) - totalReward;
    const oldLevel = updatedDoc.level;
    const crossedThresholds = guildClub.levels.filter(
      (l: { level: number; threshold: number }) =>
        l.level > oldLevel &&
        l.threshold > oldTreasury &&
        l.threshold <= (updatedDoc.treasury || 0),
    ).length;
    levelUp = await service.checkLevelUp(client, updatedDoc, {
      crossedThresholds,
    });
  }

  return {
    ok: true,
    club: levelUp?.club || updatedDoc || status.club,
    claimed,
    totalReward,
    levelUp,
  };
};

export const getLeaderboard = async (
  client: Client,
  { guildId, limit = 10 }: { guildId: string; limit?: number },
): Promise<Array<WithId<GuildClub> & { member_count: number }>> => {
  const clubs = await client.guildsClubCollection
    .find({ guildId, disbanded_at: null })
    .sort({ treasury: -1, created_at: 1 })
    .limit(limit)
    .toArray();
  return Promise.all(
    clubs.map(async (c) => {
      const count = await client.guildClubMembersCollection.countDocuments({
        guild_club_id: c.guild_club_id,
      });
      return { ...c, member_count: count };
    }),
  );
};
