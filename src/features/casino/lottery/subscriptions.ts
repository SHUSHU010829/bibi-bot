// 訂閱買票:每期前 30 分鐘逐期扣款。

import "colors";
import type { Client } from "discord.js";
import type { Filter, WithId } from "mongodb";

import { casino } from "../../../config";
import type { LotterySubscriptionDoc } from "../../../types/db/casino";
import grantCoins = require("../../economy/grantCoins");
import { getCurrentOpenDraw } from "./runDraw";
import { checkAndAnnouncePoolMilestones } from "./poolAnnouncer";
import { addTickets } from "./ticketStore";

function getTypeConfig(lotteryType: string) {
  return casino?.lottery?.types?.[lotteryType] || {};
}

function getSubConfig() {
  return casino?.lottery?.subscription || {};
}

export type ProcessSubscriptionResult =
  | { status: "no_open_draw" }
  | { status: "already_charged" }
  | { status: "insufficient"; failures: number }
  | { status: "charge_failed" }
  | { status: "charged"; charged: number; ticketIds: string[] };

/** 為單一訂閱嘗試扣款買當期票。 */
export async function processSubscription(
  client: Client,
  sub: WithId<LotterySubscriptionDoc>
): Promise<ProcessSubscriptionResult | null> {
  if (!client.userCoinsCollection || !client.lotteryTicketsCollection) return null;

  const draw = await getCurrentOpenDraw(client, sub.lotteryType);
  if (!draw) return { status: "no_open_draw" };

  // 已經為這期扣過 → 跳過(冪等)
  if (sub.lastChargedDrawId === draw.drawId) return { status: "already_charged" };

  const typeCfg = getTypeConfig(sub.lotteryType);
  const ticketPrice = typeCfg.ticketPrice || 0;
  const cost = ticketPrice * (sub.ticketsPerDraw || 1);

  // 檢查餘額
  const userDoc = await client.userCoinsCollection.findOne({
    userId: sub.userId,
    guildId: sub.guildId,
  });
  const balance = userDoc?.totalCoins || 0;
  if (balance < cost) {
    const failures = (sub.consecutiveFailures || 0) + 1;
    const threshold = getSubConfig().consecutiveFailureThreshold || 2;
    const newStatus = failures >= threshold ? ("cancelled" as const) : ("active" as const);

    await client.lotterySubscriptionsCollection.updateOne(
      { subscriptionId: sub.subscriptionId },
      {
        $set: {
          consecutiveFailures: failures,
          status: newStatus,
          updatedAt: new Date(),
        },
      }
    );

    if (newStatus === "cancelled") {
      try {
        const user = await client.users.fetch(sub.userId).catch(() => null);
        await user?.send(
          `❌ 你的樂透訂閱因連續 ${failures} 次餘額不足已自動取消。`
        ).catch(() => {});
      } catch {
        /* ignore */
      }
    }
    return { status: "insufficient", failures };
  }

  // 扣款
  const result = await grantCoins(client, {
    userId: sub.userId,
    guildId: sub.guildId,
    username: sub.username,
    amount: -cost,
    source: "bet",
    meta: {
      game: "lottery",
      lotteryType: sub.lotteryType,
      drawId: draw.drawId,
      subscriptionId: sub.subscriptionId,
      ticketCount: sub.ticketsPerDraw,
    },
  });
  if (!result) return { status: "charge_failed" };

  // 寫票券：訂閱每期同一組號碼，聚合成單一 doc + quantity（原本每張一筆）
  const { ticketIds } = await addTickets(client, {
    drawId: draw.drawId,
    lotteryType: sub.lotteryType,
    userId: sub.userId,
    guildId: sub.guildId,
    username: sub.username,
    entries: [{ numbers: sub.numbers, quantity: sub.ticketsPerDraw }],
    pricePaid: ticketPrice,
    source: "subscription",
    subscriptionId: sub.subscriptionId,
  });

  // 更新 draw 統計
  const drawDoc = await client.lotteryDrawsCollection.findOneAndUpdate(
    { _id: draw._id },
    {
      $inc: {
        pool: cost,
        totalRevenue: cost,
        totalTickets: sub.ticketsPerDraw,
      },
      $set: { updatedAt: new Date() },
    },
    { returnDocument: "after" }
  );

  // 訂閱統計
  const drawsRemaining = (sub.drawsRemaining || 1) - 1;
  const newStatus = drawsRemaining <= 0 ? ("completed" as const) : ("active" as const);
  await client.lotterySubscriptionsCollection.updateOne(
    { subscriptionId: sub.subscriptionId },
    {
      $set: {
        consecutiveFailures: 0,
        drawsRemaining,
        status: newStatus,
        nextDrawId: null,
        lastChargedDrawId: draw.drawId,
        updatedAt: new Date(),
      },
      $inc: {
        totalTicketsBought: sub.ticketsPerDraw,
        totalSpent: cost,
      },
    }
  );

  // 觸發里程碑檢查
  if (drawDoc) {
    await checkAndAnnouncePoolMilestones(client, drawDoc._id);
  }

  return {
    status: "charged",
    charged: cost,
    ticketIds,
  };
}

export async function processAllSubscriptions(
  client: Client,
  options: { lotteryType?: string } = {}
): Promise<void> {
  if (!client.lotterySubscriptionsCollection) return;
  const filter: Filter<LotterySubscriptionDoc> = { status: "active" };
  if (options.lotteryType) filter.lotteryType = options.lotteryType;
  const subs = await client.lotterySubscriptionsCollection.find(filter).toArray();
  let successCount = 0;
  let failCount = 0;
  for (const sub of subs) {
    try {
      const r = await processSubscription(client, sub);
      if (r?.status === "charged") successCount++;
      else if (r?.status === "insufficient") failCount++;
    } catch (err) {
      console.log(
        `[LOTTERY] 訂閱處理失敗 ${sub.subscriptionId}:${(err as Error).message}`.red
      );
      failCount++;
    }
  }
  const tag = options.lotteryType ? `[${options.lotteryType}] ` : "";
  console.log(
    `[LOTTERY] ${tag}訂閱排程完成。成功 ${successCount} / 失敗 ${failCount} / 總計 ${subs.length}`.cyan
  );
}
