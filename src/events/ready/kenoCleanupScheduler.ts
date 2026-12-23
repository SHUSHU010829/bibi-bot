import { registerCron } from "../../utils/cronRegistry";

import { casino } from "../../config";
import grantCoins = require("../../features/economy/grantCoins");
import { notifyAbandon } from "../../features/casino/notifyAbandon";
import type { Client } from "discord.js";
import logger = require("../../utils/logger");

// 尋寶（Keno）中途離場：expiresAt 過了還是 selecting → 退回本金。

async function sweepOnce(client: Client) {
  if (!client.kenoGamesCollection) return { refunded: 0 };

  const now = new Date();
  const cursor = client.kenoGamesCollection.find({
    status: "selecting",
    expiresAt: { $lt: now },
  });

  let refunded = 0;
  while (await cursor.hasNext()) {
    const g = await cursor.next();
    // hasNext() 已經確認還有文件，next() 不會回 null
    if (!g) break;
    const refund = g.bet || 0;

    if (refund > 0) {
      await grantCoins(client, {
        userId: g.userId,
        guildId: g.guildId,
        username: g.username,
        amount: refund,
        source: "payout",
        meta: {
          game: "keno",
          result: "abandoned_refund",
          gameId: g.gameId,
          bet: g.bet,
        },
      });
    }

    await client.kenoGamesCollection.updateOne(
      { _id: g._id, status: "selecting" },
      {
        $set: {
          status: "abandoned",
          result: "abandoned_refund",
          payout: refund,
          updatedAt: new Date(),
        },
      }
    );

    if (refund > 0) {
      await notifyAbandon(client, g.userId, {
        game: "keno",
        kind: "refund",
        amount: refund,
      });
    }

    refunded += 1;
    logger.debug(
      `[KENO] 退回未完成局 user=${g.userId} game=${g.gameId} refund=${refund}`);
  }
  return { refunded };
}

async function kenoCleanupScheduler(client: Client) {
  const cfg = casino?.keno || {};
  if (cfg.enabled === false) return;

  registerCron(client, {
    name: "casino.keno.cleanup",
    label: "尋寶放棄局清理",
    schedule: "* * * * *",
    runner: () => sweepOnce(client),
  });
}

export = kenoCleanupScheduler;
