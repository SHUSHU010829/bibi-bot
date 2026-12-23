import { registerCron } from "../../utils/cronRegistry";

import { casino } from "../../config";
import grantCoins = require("../../features/economy/grantCoins");
import { notifyAbandon } from "../../features/casino/notifyAbandon";
import type { Client } from "discord.js";
import logger = require("../../utils/logger");

// 踩地雷中途離場：expiresAt 過了還是 playing → 視玩家狀態退錢
//   - 還沒翻過任何一格：退回原始 bet
//   - 至少翻過 1 格：直接幫他 cash out（拿走當前派彩）

async function sweepOnce(client: Client) {
  if (!client.minesGamesCollection) return { refunded: 0 };

  const now = new Date();
  const cursor = client.minesGamesCollection.find({
    status: "playing",
    expiresAt: { $lt: now },
  });

  let refunded = 0;
  while (await cursor.hasNext()) {
    const g = await cursor.next();
    // hasNext() 已經確認還有文件，next() 不會回 null
    if (!g) break;
    const revealed = (g.revealed || []).length;
    const mult = g.multiplier || 1;
    const refund =
      revealed > 0 ? Math.floor((g.bet || 0) * mult) : g.bet || 0;
    const resultTag = revealed > 0 ? "abandoned_cashout" : "abandoned_refund";

    if (refund > 0) {
      await grantCoins(client, {
        userId: g.userId,
        guildId: g.guildId,
        username: g.username,
        amount: refund,
        source: "payout",
        meta: {
          game: "mines",
          result: resultTag,
          gameId: g.gameId,
          bet: g.bet,
          revealed,
          multiplier: mult,
        },
      });
    }

    await client.minesGamesCollection.updateOne(
      { _id: g._id, status: "playing" },
      {
        $set: {
          status: "abandoned",
          result: resultTag,
          payout: refund,
          updatedAt: new Date(),
        },
      }
    );

    await notifyAbandon(client, g.userId, {
      game: "mines",
      kind: revealed > 0 ? "cashout" : "refund",
      amount: refund,
      detail: revealed > 0 ? `翻了 ${revealed} 格・×${mult}` : undefined,
    });

    refunded += 1;
    logger.debug(
      `[MN] 退回未完成局 user=${g.userId} game=${g.gameId} revealed=${revealed} refund=${refund}`);
  }
  return { refunded };
}

async function minesCleanupScheduler(client: Client) {
  const cfg = casino?.mines || {};
  if (cfg.enabled === false) return;

  registerCron(client, {
    name: "casino.mines.cleanup",
    label: "踩地雷 放棄局清理",
    schedule: "* * * * *",
    runner: () => sweepOnce(client),
  });
}

export = minesCleanupScheduler;
