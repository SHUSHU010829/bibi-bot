import "colors";
import { DateTime } from "luxon";
import type { Client, GuildMember } from "discord.js";
import type { WithId } from "mongodb";
import { questSystem } from "../../config";
import { dailyQuests, weeklyQuests } from "./questDefinitions";
import type { QuestDef } from "./questDefinitions";
import type { QuestAssignment, QuestTier } from "../../types/db";
import type { MemberLike } from "../../utils/memberRoles";
import grantCoins = require("../economy/grantCoins");
import backfillQuestProgress = require("./questBackfill");
import { isModuleEnabled } from "../guildSettings/service";

const TZ = (): string => questSystem?.resetTimezone || "Asia/Taipei";

const cfg = () => questSystem?.assignment || {};
export const isEnabled = (): boolean => cfg().enabled !== false;

export const periodFor = (tier: QuestTier): string => {
  if (tier === "weekly") {
    return DateTime.now().setZone(TZ()).toFormat("kkkk-'W'WW");
  }
  return DateTime.now().setZone(TZ()).toISODate() as string;
};

/** 這個伺服器做得到的任務；關閉的功能不出題。 */
export const poolFor = (tier: QuestTier, guildId: string): QuestDef[] =>
  (tier === "weekly" ? weeklyQuests() : dailyQuests()).filter(
    (q) => !q.module || isModuleEnabled(guildId, q.module),
  );
export const poolSizeFor = (tier: QuestTier): number =>
  tier === "weekly" ? cfg().weeklyPoolSize ?? 4 : cfg().dailyPoolSize ?? 5;
export const rerollCostFor = (tier: QuestTier): number =>
  cfg().rerollCost?.[tier] ?? (tier === "weekly" ? 200 : 100);
export const skipCostFor = (tier: QuestTier): number =>
  cfg().skipCost?.[tier] ?? (tier === "weekly" ? 100 : 30);
export const actionLimitFor = (tier: QuestTier): number =>
  cfg().actionLimit?.[tier] ?? (tier === "weekly" ? 2 : 4);

/** 重抽 / 跳過要扣費，所以要帶呼叫端的身份資訊給 grantCoins。 */
export interface QuestActionOpts {
  username?: string;
  avatarHash?: string | null;
  member?: MemberLike;
}

export type RerollResult =
  | { ok: false; reason: "disabled" | "no_assignment" | "not_in_pool" | "already_skipped" | "already_claimed" | "pool_exhausted" | "stale" | "charge_failed" }
  | { ok: false; reason: "over_limit"; used: number; limit: number }
  | { ok: true; from: string; to: string; cost: number; used: number; limit: number };

export type SkipResult =
  | { ok: false; reason: "disabled" | "no_assignment" | "not_in_pool" | "already_skipped" | "already_claimed" | "stale" | "charge_failed" }
  | { ok: false; reason: "over_limit"; used: number; limit: number }
  | { ok: true; questId: string; cost: number; used: number; limit: number };

// spawnChance：< 1 的稀有任務獨立擲骰，未命中就被排除在候選池外。
// 命中的稀有任務會「擠掉」一個普通任務的位置，讓最終池大小維持 n。
// 命中機率即為「該稀有任務出現在玩家當期指派裡」的整體機率。
function pickRandomIds(pool: QuestDef[], n: number): string[] {
  const normal: string[] = [];
  const rare: string[] = [];
  for (const q of pool) {
    const chance = typeof q.spawnChance === "number" ? q.spawnChance : 1;
    if (chance >= 1) normal.push(q.id);
    else if (chance > 0 && Math.random() < chance) rare.push(q.id);
  }
  const shuffled = [...normal];
  for (let i = shuffled.length - 1; i > 0; i -= 1) {
    const j = Math.floor(Math.random() * (i + 1));
    [shuffled[i], shuffled[j]] = [shuffled[j], shuffled[i]];
  }
  const picked = shuffled.slice(0, Math.min(n, shuffled.length));
  for (const rid of rare) {
    if (picked.length < n) {
      picked.push(rid);
    } else {
      picked[Math.floor(Math.random() * picked.length)] = rid;
    }
  }
  return picked;
}

export async function getOrCreateAssignment(
  client: Client,
  userId: string,
  guildId: string,
  tier: QuestTier,
): Promise<WithId<QuestAssignment> | null> {
  if (!client.questAssignmentsCollection) return null;
  const period = periodFor(tier);
  const existing = await client.questAssignmentsCollection.findOne({
    userId,
    guildId,
    tier,
    period,
  });
  if (existing) return existing;

  const pool = poolFor(tier, guildId);
  if (pool.length === 0) return null;
  const size = Math.min(poolSizeFor(tier), pool.length);
  const quests = pickRandomIds(pool, size);
  const now = new Date();

  const upserted = await client.questAssignmentsCollection.findOneAndUpdate(
    { userId, guildId, tier, period },
    {
      $setOnInsert: {
        userId,
        guildId,
        tier,
        period,
        quests,
        skipped: [],
        rerollsUsed: 0,
        skipsUsed: 0,
        createdAt: now,
      },
      $set: { updatedAt: now },
    },
    { upsert: true, returnDocument: "after" },
  );
  // mongodb v6 的 findOneAndUpdate 直接回文件，原本的 `upserted?.value || upserted` 是 v5 殘留。
  const doc = upserted;

  // 首次建立指派時，把當期已經做過的活動回填進 QuestProgress
  // （findOneAndUpdate 的 upsert + $setOnInsert 在「真的有新增」時 createdAt 才會等於 now）
  if (doc && doc.createdAt instanceof Date && doc.createdAt.getTime() === now.getTime()) {
    await Promise.all(
      (doc.quests || []).map((qid) =>
        backfillQuestProgress(client, userId, guildId, qid).catch(() => {}),
      ),
    );
  }

  return doc;
}

// 是否為玩家本期指派的任務（未指派 / 已 skip → false）。
// assignment 未啟用時退回「全部視為已指派」相容舊行為。
export async function isQuestAssigned(
  client: Client,
  userId: string,
  guildId: string,
  tier: QuestTier,
  questId: string,
): Promise<boolean> {
  if (!isEnabled()) return true;
  const a = await getOrCreateAssignment(client, userId, guildId, tier);
  if (!a) return false;
  if (!a.quests?.includes(questId)) return false;
  if (a.skipped?.includes(questId)) return false;
  return true;
}

export async function rerollQuest(
  client: Client,
  userId: string,
  guildId: string,
  tier: QuestTier,
  questId: string,
  opts: QuestActionOpts = {},
): Promise<RerollResult> {
  if (!isEnabled()) return { ok: false as const, reason: "disabled" as const };
  if (!client.questAssignmentsCollection || !client.questProgressCollection) {
    return { ok: false as const, reason: "disabled" as const };
  }

  const assignment = await getOrCreateAssignment(client, userId, guildId, tier);
  if (!assignment) return { ok: false as const, reason: "no_assignment" as const };
  if (!assignment.quests?.includes(questId)) return { ok: false as const, reason: "not_in_pool" as const };
  if (assignment.skipped?.includes(questId)) return { ok: false as const, reason: "already_skipped" as const };

  const period = assignment.period;
  const progress = await client.questProgressCollection.findOne({
    userId,
    guildId,
    questId,
    period,
  });
  if (progress?.claimed) return { ok: false as const, reason: "already_claimed" as const };

  const limit = actionLimitFor(tier);
  const used = (assignment.rerollsUsed || 0) + (assignment.skipsUsed || 0);
  if (used >= limit) {
    return { ok: false as const, reason: "over_limit" as const, used, limit };
  }

  const poolIds = poolFor(tier, guildId).map((q) => q.id);
  const exclude = new Set([...(assignment.quests || []), ...(assignment.skipped || [])]);
  const candidates = poolIds.filter((id) => !exclude.has(id));
  if (candidates.length === 0) return { ok: false as const, reason: "pool_exhausted" as const };
  const newQuestId = candidates[Math.floor(Math.random() * candidates.length)];

  // 用 $expr 原子檢查「rerollsUsed + skipsUsed < limit」，避免併發超額
  const swap = await client.questAssignmentsCollection.findOneAndUpdate(
    {
      userId,
      guildId,
      tier,
      period,
      quests: questId,
      $expr: { $lt: [{ $add: ["$rerollsUsed", "$skipsUsed"] }, limit] },
    },
    {
      $set: { "quests.$": newQuestId, updatedAt: new Date() },
      $inc: { rerollsUsed: 1 },
    },
    { returnDocument: "after" },
  );
  const after = swap;
  if (!after) return { ok: false as const, reason: "stale" as const };

  const cost = rerollCostFor(tier);
  if (cost > 0) {
    const grant = await grantCoins(client, {
      userId,
      guildId,
      username: opts.username,
      avatarHash: opts.avatarHash,
      amount: -cost,
      source: "quest_reroll",
      member: opts.member,
      meta: { tier, from: questId, to: newQuestId, period },
    });
    if (!grant) {
      await client.questAssignmentsCollection
        .updateOne(
          { userId, guildId, tier, period, quests: newQuestId },
          { $set: { "quests.$": questId }, $inc: { rerollsUsed: -1 } },
        )
        .catch(() => {});
      return { ok: false as const, reason: "charge_failed" as const };
    }
  }

  // 重抽到新任務時，把當期已經做過的活動回填進新任務的進度
  await backfillQuestProgress(client, userId, guildId, newQuestId).catch(() => {});

  return {
    ok: true as const,
    from: questId,
    to: newQuestId,
    cost,
    used: (after.rerollsUsed || 0) + (after.skipsUsed || 0),
    limit,
  };
}

export async function skipQuest(
  client: Client,
  userId: string,
  guildId: string,
  tier: QuestTier,
  questId: string,
  opts: QuestActionOpts = {},
): Promise<SkipResult> {
  if (!isEnabled()) return { ok: false as const, reason: "disabled" as const };
  if (!client.questAssignmentsCollection || !client.questProgressCollection) {
    return { ok: false as const, reason: "disabled" as const };
  }

  const assignment = await getOrCreateAssignment(client, userId, guildId, tier);
  if (!assignment) return { ok: false as const, reason: "no_assignment" as const };
  if (!assignment.quests?.includes(questId)) return { ok: false as const, reason: "not_in_pool" as const };
  if (assignment.skipped?.includes(questId)) return { ok: false as const, reason: "already_skipped" as const };

  const period = assignment.period;
  const progress = await client.questProgressCollection.findOne({
    userId,
    guildId,
    questId,
    period,
  });
  if (progress?.claimed) return { ok: false as const, reason: "already_claimed" as const };

  const limit = actionLimitFor(tier);
  const used = (assignment.rerollsUsed || 0) + (assignment.skipsUsed || 0);
  if (used >= limit) {
    return { ok: false as const, reason: "over_limit" as const, used, limit };
  }

  const upd = await client.questAssignmentsCollection.findOneAndUpdate(
    {
      userId,
      guildId,
      tier,
      period,
      quests: questId,
      skipped: { $ne: questId },
      $expr: { $lt: [{ $add: ["$rerollsUsed", "$skipsUsed"] }, limit] },
    },
    {
      $addToSet: { skipped: questId },
      $inc: { skipsUsed: 1 },
      $set: { updatedAt: new Date() },
    },
    { returnDocument: "after" },
  );
  const after = upd;
  if (!after) return { ok: false as const, reason: "stale" as const };

  const cost = skipCostFor(tier);
  if (cost > 0) {
    const grant = await grantCoins(client, {
      userId,
      guildId,
      username: opts.username,
      avatarHash: opts.avatarHash,
      amount: -cost,
      source: "quest_skip",
      member: opts.member,
      meta: { tier, questId, period },
    });
    if (!grant) {
      await client.questAssignmentsCollection
        .updateOne(
          { userId, guildId, tier, period },
          { $pull: { skipped: questId }, $inc: { skipsUsed: -1 } },
        )
        .catch(() => {});
      return { ok: false as const, reason: "charge_failed" as const };
    }
  }

  return {
    ok: true as const,
    questId,
    cost,
    used: (after.rerollsUsed || 0) + (after.skipsUsed || 0),
    limit,
  };
}

// 限時活動任務（`evt-<id>`）不走指派系統，回 null。
export function tierFromPeriod(
  period: string | null | undefined,
): QuestTier | null {
  if (period === "weekly") return "weekly";
  if (typeof period === "string" && period.startsWith("evt-")) return null;
  return "daily";
}
