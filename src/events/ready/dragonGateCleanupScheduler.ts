import { registerCron } from "../../utils/cronRegistry";

import { casino } from "../../config";
import grantCoins = require("../../features/economy/grantCoins");
import { notifyAbandon } from "../../features/casino/notifyAbandon";
import type { Client } from "discord.js";
import type { DragonGateGameDoc } from "../../types/db/casino";
import logger = require("../../utils/logger");

// 射龍門中途離場：expiresAt 過了還在 awaitingChoice → 退回入場費 ante。
// 玩家根本還沒決定要不要補，視為不該被罰；ante 全額退還。
// （已進入 settled 的不會被掃到。）

async function sweepOnce(client: Client) {
  if (!client.dragonGateGamesCollection) return { refunded: 0 };

  const now = new Date();
  const cursor = client.dragonGateGamesCollection.find({
    // "playing" 是舊版文件留下的狀態（現在只寫 awaitingChoice / settled / abandoned），
    // 留在查詢裡才清得掉那些舊局
    status: {
      $in: ["awaitingChoice", "playing"] as unknown as DragonGateGameDoc["status"][],
    },
    expiresAt: { $lt: now },
  });

  let refunded = 0;
  while (await cursor.hasNext()) {
    const g = await cursor.next();
    // hasNext() 已經確認還有文件，next() 不會回 null
    if (!g) break;
    const refund = g.ante || 0;
    const resultTag = "abandoned_refund";

    if (refund > 0) {
      await grantCoins(client, {
        userId: g.userId,
        guildId: g.guildId,
        username: g.username,
        amount: refund,
        source: "payout",
        meta: {
          game: "dragonGate",
          result: resultTag,
          gameId: g.gameId,
          ante: g.ante,
          bet: g.bet,
          lock: g.lock,
        },
      });
    }

    await client.dragonGateGamesCollection.updateOne(
      {
        _id: g._id,
        status: {
          $in: ["awaitingChoice", "playing"] as unknown as DragonGateGameDoc["status"][],
        },
      },
      {
        $set: {
          status: "abandoned",
          result: resultTag,
          payout: refund,
          updatedAt: new Date(),
        },
      }
    );

    if (refund > 0) {
      await notifyAbandon(client, g.userId, {
        game: "dragonGate",
        kind: "refund",
        amount: refund,
        detail: "入場費",
      });
    }

    refunded += 1;
    logger.debug(
      `[DG] 退回未完成局 user=${g.userId} game=${g.gameId} refund=${refund}`);
  }
  return { refunded };
}

async function dragonGateCleanupScheduler(client: Client) {
  const cfg = casino?.dragonGate || {};
  if (cfg.enabled === false) return;

  registerCron(client, {
    name: "casino.dragonGate.cleanup",
    label: "射龍門放棄局清理",
    schedule: "* * * * *",
    runner: () => sweepOnce(client),
  });
}

export = dragonGateCleanupScheduler;
