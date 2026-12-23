import { registerCron } from "../../utils/cronRegistry";

import { casino } from "../../config";
import {
closeTable,
  autoActOnTimeout,
  postThreadAnnouncement
} from "../../features/casino/poker/service";
import { errMessage } from "../../utils/errorInfo";
import type { Client } from "discord.js";
import logger = require("../../utils/logger");

async function sweepTables(client: Client) {
  if (!client.pokerGamesCollection) return { closed: 0 };
  const now = new Date();
  const cursor = client.pokerGamesCollection.find({
    status: { $in: ["waiting", "playing", "settled"] },
    expiresAt: { $lt: now },
  });
  let closed = 0;
  while (await cursor.hasNext()) {
    const doc = await cursor.next();
    // hasNext() 已經確認還有文件，next() 不會回 null
    if (!doc) break;
    logger.debug(
      `[POKER] 牌桌逾時 gameId=${doc.gameId} status=${doc.status} thread=${doc.threadId}`);
    try {
      await closeTable(client, doc, { reason: "abandoned_timeout" });
      closed += 1;
    } catch (e) {
      logger.error(`[POKER] closeTable 失敗 gameId=${doc.gameId}: ${errMessage(e)}`);
    }
  }
  return { closed };
}

async function sweepActions(client: Client) {
  if (!client.pokerGamesCollection) return { warned: 0, autoActed: 0 };
  const now = new Date();

  // 1) 倒數剩 ≤15 秒 → 發提醒（每位玩家每回合只發一次）
  const warnAt = new Date(now.getTime() + 15 * 1000);
  const warnCursor = client.pokerGamesCollection.find({
    status: "playing",
    actionWarningFired: { $ne: true },
    actionDeadline: { $lt: warnAt, $gt: now },
  });
  let warned = 0;
  while (await warnCursor.hasNext()) {
    const doc = await warnCursor.next();
    // hasNext() 已經確認還有文件，next() 不會回 null
    if (!doc) break;
    try {
      const actor = doc.players[doc.toActIdx];
      if (actor) {
        const ts = doc.actionDeadline
          ? Math.floor(new Date(doc.actionDeadline).getTime() / 1000)
          : null;
        await postThreadAnnouncement(
          client,
          doc,
          `⏰ <@${actor.userId}> **剩 15 秒**${ts ? ` ・ <t:${ts}:R> 過期` : ""}\n-# 不動就會自動處理（沒人下注 → 過牌；有人下注 → 棄牌）`,
          [actor.userId]
        );
      }
      await client.pokerGamesCollection.updateOne(
        { _id: doc._id },
        { $set: { actionWarningFired: true } }
      );
      warned += 1;
    } catch (e) {
      logger.error(`[POKER] 倒數提醒失敗 gameId=${doc.gameId}: ${errMessage(e)}`);
    }
  }

  // 2) 已過期 → auto-fold/check
  const cursor = client.pokerGamesCollection.find({
    status: "playing",
    actionDeadline: { $lt: now, $ne: null },
  });
  let autoActed = 0;
  while (await cursor.hasNext()) {
    const doc = await cursor.next();
    // hasNext() 已經確認還有文件，next() 不會回 null
    if (!doc) break;
    try {
      await autoActOnTimeout(client, doc);
      autoActed += 1;
    } catch (e) {
      logger.error(`[POKER] auto-fold 失敗 gameId=${doc.gameId}: ${errMessage(e)}`);
    }
  }
  return { warned, autoActed };
}

async function pokerCleanupScheduler(client: Client) {
  const cfg = casino?.poker || {};
  if (cfg.enabled === false) return;

  registerCron(client, {
    name: "casino.poker.tableSweep",
    label: "撲克牌桌逾時清理",
    schedule: "* * * * *",
    runner: () => sweepTables(client),
  });

  // 每 10 秒掃一次行動倒數，逾時自動 fold/check
  registerCron(client, {
    name: "casino.poker.actionSweep",
    label: "撲克行動倒數掃描",
    schedule: "*/10 * * * * *",
    runner: () => sweepActions(client),
  });
}

export = pokerCleanupScheduler;
