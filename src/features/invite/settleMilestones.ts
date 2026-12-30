// 邀請獎勵分期發放：每天看一次被邀請的朋友還在不在、有沒有真的在活動。
import type { Client } from "discord.js";
import { DateTime } from "luxon";
import { inviteSystem } from "../../config";
import type { InviteRecordDoc } from "../../types/db";
import type { WithId } from "mongodb";
import grantCoins = require("../economy/grantCoins");
import { grantPerks } from "./partners";
import { countPaidThisMonth, dueStage } from "./stayReward";
import logger = require("../../utils/logger");

const DAY_MS = 86400000;
const cfg = inviteSystem.stay;
const dayOf = (at: Date) => DateTime.fromJSDate(at).setZone(inviteSystem.dailyResetTimezone).toISODate() as string;

async function activity(client: Client, record: InviteRecordDoc) {
  const { guildId, inviteeId: userId, joinedAt } = record;
  const from = dayOf(joinedAt);
  const [chat, trips, gates] = await Promise.all([
    client.messageStatsCollection.distinct("date", { userId, guildId, date: { $gte: from } }),
    client.sortieTripsCollection.distinct("day", { userId, guildId, created_at: { $gte: joinedAt } }),
    client.gateEventsCollection.distinct("day", {
      guildId,
      created_at: { $gte: joinedAt },
      [`choices.${userId}`]: { $exists: true },
    }),
  ]);
  const actions = [...trips, ...gates];
  return { activeDays: new Set([...chat, ...actions]).size, hasAction: actions.length > 0 };
}

async function payFirst(client: Client, record: WithId<InviteRecordDoc>): Promise<void> {
  const { guildId, inviterId, inviteeId } = record;
  // 超過每月人數的，兩個人的獎勵都留到下個月再發
  if ((await countPaidThisMonth(client, guildId, inviterId)) >= cfg.monthlyMax) return;
  await grantCoins(client, {
    userId: inviteeId,
    guildId,
    amount: cfg.inviteeBonus,
    source: "invite_welcome",
    onceKey: `invite_stay:${inviteeId}`,
    meta: { inviterId },
  });
  await payInviter(client, record, "first");
}

async function payInviter(client: Client, record: WithId<InviteRecordDoc>, stage: "first" | "second"): Promise<void> {
  const { guildId, inviterId, inviteeId } = record;
  const amount = stage === "first" ? cfg.firstReward : cfg.secondReward;
  await grantCoins(client, {
    userId: inviterId,
    guildId,
    amount,
    source: "invite_reward",
    onceKey: `invite_${stage}:${inviteeId}`,
    meta: { inviteeId, stage },
  });
  await client.inviteRecordsCollection.updateOne(
    { _id: record._id },
    { $set: { [stage === "first" ? "firstPaidAt" : "secondPaidAt"]: new Date() }, $inc: { rewardGranted: amount } },
  );
}

export async function settleMilestones(client: Client): Promise<void> {
  const now = Date.now();
  const records = await client.inviteRecordsCollection
    .find({
      plan: 2,
      status: "active",
      secondPaidAt: { $exists: false },
      joinedAt: {
        $lte: new Date(now - cfg.firstDays * DAY_MS),
        $gte: new Date(now - cfg.trackDays * DAY_MS),
      },
    })
    .sort({ joinedAt: 1 })
    .toArray();
  for (const record of records) {
    try {
      const stage = dueStage(record, { ...(await activity(client, record)), now });
      if (!stage) continue;
      const guild = client.guilds.cache.get(record.guildId);
      // 機器人離線時漏掉的退出事件，發錢前再確認一次人還在
      if (!(await guild?.members.fetch(record.inviteeId).catch(() => null))) continue;
      if (stage === "first") await payFirst(client, record);
      else await payInviter(client, record, "second");
    } catch (error) {
      logger.error(`[INVITE] 分期發放 ${record.inviteeId}: ${error}`);
    }
  }
  await settlePerks(client);
}

/** 發過第一筆、還沒拿到稱號和顏色的；中斷的下次接著發 */
async function settlePerks(client: Client): Promise<void> {
  const records = await client.inviteRecordsCollection
    .find({ plan: 2, status: "active", firstPaidAt: { $exists: true }, perksPaidAt: { $exists: false } })
    .toArray();
  for (const record of records) {
    const guild = client.guilds.cache.get(record.guildId);
    if (!guild) continue;
    await grantPerks(client, guild, record).catch((e) => logger.error(`[INVITE] 同鄉獎勵 ${record.inviteeId}: ${e}`));
  }
}
