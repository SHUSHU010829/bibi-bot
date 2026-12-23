import { registerCron } from "../../utils/cronRegistry";

import { casino } from "../../config";
import grantCoins = require("../../features/economy/grantCoins");
import { notifyAbandon } from "../../features/casino/notifyAbandon";
import type { Client } from "discord.js";
import logger = require("../../utils/logger");

// 每分鐘掃 expiresAt 過期但 status 還是 'betting' 的局，
// 視為玩家放棄 → 全額退回 totalBudget 並標記 abandoned。

async function sweepOnce(client: Client) {
  if (!client.rouletteGamesCollection) return { refunded: 0 };

  const now = new Date();
  const cursor = client.rouletteGamesCollection.find({
    status: 'betting',
    expiresAt: { $lt: now },
  });

  let refunded = 0;
  while (await cursor.hasNext()) {
    const g = await cursor.next();
    // hasNext() 已經確認還有文件，next() 不會回 null
    if (!g) break;

    // 用 status 條件防 race（玩家按取消 & cron 同時跑）
    const updated = await client.rouletteGamesCollection.findOneAndUpdate(
      { _id: g._id, status: 'betting' },
      {
        $set: {
          status: 'abandoned',
          result: null,
          payout: g.totalBudget,
          updatedAt: new Date(),
        },
      }
    );
    if (!updated) continue; // 已被搶先處理，跳過

    await grantCoins(client, {
      userId: g.userId,
      guildId: g.guildId,
      username: g.username,
      amount: g.totalBudget,
      source: 'payout',
      meta: {
        game: 'roulette',
        reason: 'timeout',
        gameId: g.gameId,
        totalBudget: g.totalBudget,
      },
    });

    await notifyAbandon(client, g.userId, {
      game: "roulette",
      kind: "refund",
      amount: g.totalBudget,
    });

    refunded += 1;
    logger.debug(
      `[ROULETTE] 退回逾時局 user=${g.userId} game=${g.gameId} refund=${g.totalBudget}`);
  }
  return { refunded };
}

async function rouletteCleanupScheduler(client: Client) {
  const cfg = casino?.roulette || {};
  if (cfg.enabled === false) return;

  registerCron(client, {
    name: 'casino.roulette.cleanup',
    label: '輪盤放棄局清理',
    schedule: '* * * * *',
    runner: () => sweepOnce(client),
  });
}

export = rouletteCleanupScheduler;
