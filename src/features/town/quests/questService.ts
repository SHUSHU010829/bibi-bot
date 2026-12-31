// 鎮民委託與週目標。進度一律從出勤、委託、商隊的紀錄即時算，不另外累加。
import type { Client } from "discord.js";
import { DateTime } from "luxon";
import { town } from "../../../config";
import grantCoins = require("../../economy/grantCoins");
import { getOrCreate } from "../../mining/miningProfile";
import * as apService from "../apService";
import { grantSupplies } from "../supplies";
import { currentWeek } from "../roles";
import { relayCount } from "../expedition/expeditionService";
import { requestFor, weeklyVerdict, type GoalState } from "./questRules";

export interface QuestActor {
  userId: string;
  guildId: string;
  username?: string;
}

const weekStart = () => DateTime.now().setZone(town.timezone).startOf("week").toJSDate();

async function goalProgress(client: Client, userId: string, guildId: string): Promise<Record<string, number>> {
  const since = weekStart();
  const week = currentWeek();
  const trips = client.sortieTripsCollection;
  const settled = { guildId, settled_at: { $gte: since } };
  const [profile, tripCount, deep, helped, served, escort, raid, relay] = await Promise.all([
    apService.getOrCreateTownProfile(client, userId, guildId),
    trips.countDocuments({ userId, guildId, created_at: { $gte: since } }),
    trips.countDocuments({ userId, guildId, created_at: { $gte: since }, segment: { $gte: 3 }, outcome: { $in: ["stop", "done"] } }),
    client.commissionsCollection.countDocuments({ ...settled, status: "done", helperId: userId }),
    client.commissionsCollection.countDocuments({ ...settled, status: "done", requesterId: userId }),
    client.caravansCollection.countDocuments({ ...settled, "escorts.userId": userId, raided: false }),
    client.caravansCollection.countDocuments({ ...settled, "raiders.userId": userId }),
    relayCount(client, userId, guildId, since),
  ]);
  return {
    trips: tripCount,
    deep,
    requests: profile.request_week === week ? profile.request_days?.length || 0 : 0,
    challenge: profile.challenge?.week === week ? profile.challenge.used : 0,
    helped,
    served,
    escort,
    raid,
    relay,
  };
}

const activeThisWeek = async (client: Client, guildId: string) =>
  (await client.sortieTripsCollection.distinct("userId", { guildId, created_at: { $gte: weekStart() } })).length;

export async function getBoard(client: Client, userId: string, guildId: string) {
  const day = apService.todayKey();
  const week = currentWeek();
  const [progress, active, profile, mining] = await Promise.all([
    goalProgress(client, userId, guildId),
    activeThisWeek(client, guildId),
    apService.getOrCreateTownProfile(client, userId, guildId),
    getOrCreate(client, userId, guildId),
  ]);
  const goals: GoalState[] = town.quests.goals.map((g) => ({ ...g, progress: Math.min(g.target, progress[g.id] || 0) }));
  const request = requestFor(userId, day);
  const [bag, key] = request.field.split(".");
  const have = (mining[bag as "backpack" | "fish_bag"] as Record<string, number | undefined> | undefined)?.[key] || 0;
  return {
    goals,
    verdict: weeklyVerdict(goals, active),
    claimed: profile.quest_claimed_week === week,
    request: {
      ...request,
      have,
      done: profile.request_week === week && !!profile.request_days?.includes(day),
    },
  };
}

export type QuestBoard = Awaited<ReturnType<typeof getBoard>>;

export async function deliverRequest(client: Client, actor: QuestActor): Promise<"ok" | "done" | "short"> {
  const { userId, guildId } = actor;
  const day = apService.todayKey();
  const week = currentWeek();
  const request = requestFor(userId, day);
  await apService.getOrCreateTownProfile(client, userId, guildId);
  // 先佔住今天，避免連點交兩次
  await client.townProfilesCollection.updateOne(
    { userId, guildId, request_week: { $ne: week } },
    { $set: { request_week: week, request_days: [] } },
  );
  const marked = await client.townProfilesCollection.updateOne(
    { userId, guildId, request_days: { $ne: day } },
    { $push: { request_days: day } },
  );
  if (!marked.modifiedCount) return "done";
  const paid = await client.miningProfilesCollection.updateOne(
    { userId, guildId, [request.field]: { $gte: request.qty } },
    { $inc: { [request.field]: -request.qty }, $set: { updatedAt: new Date() } },
  );
  if (!paid.modifiedCount) {
    await client.townProfilesCollection.updateOne({ userId, guildId }, { $pull: { request_days: day } });
    return "short";
  }
  await grantCoins(client, {
    userId,
    guildId,
    username: actor.username,
    amount: town.quests.requestReward,
    source: "town_quest",
    meta: { kind: "request", day },
  });
  return "ok";
}

export async function claimWeekly(client: Client, actor: QuestActor): Promise<"ok" | "claimed" | "incomplete"> {
  const { userId, guildId } = actor;
  const board = await getBoard(client, userId, guildId);
  if (board.claimed) return "claimed";
  if (!board.verdict.complete) return "incomplete";
  const week = currentWeek();
  const marked = await client.townProfilesCollection.updateOne(
    { userId, guildId, quest_claimed_week: { $ne: week } },
    { $set: { quest_claimed_week: week } },
  );
  if (!marked.modifiedCount) return "claimed";
  await grantCoins(client, {
    userId,
    guildId,
    username: actor.username,
    amount: town.quests.weeklyReward,
    source: "town_quest",
    meta: { kind: "weekly", week },
  });
  await grantSupplies(client, userId, guildId, town.quests.weeklySupplies);
  return "ok";
}
