import { registerCron } from "../../utils/cronRegistry";

import { casino } from "../../config";
import grantCoins = require("../../features/economy/grantCoins");
import { notifyAbandon } from "../../features/casino/notifyAbandon";
import { settleRetroactive, CrashSettled } from "../../features/casino/crash/engine";
import { buildSettledPayload } from "../../features/casino/crash/renderer";
import { errMessage } from "../../utils/errorInfo";
import type { Client, GuildTextBasedChannel } from "discord.js";
import type { MatchKeysAndValues, WithId } from "mongodb";
import type { CrashGameDoc } from "../../types/db/casino";
import logger = require("../../utils/logger");

// 重啟 / 異常後沒被 tick 收尾的局：bustAt 過了還 playing → 回放邏輯結算
//   有 autocashout 且 autocashoutAt < bustAt → 視為自動收手成功 → 補派彩
//   否則 → 視為爆炸，bet 已扣不退
//
// 同時補上訊息 edit（拿得到 channelId / messageId 才嘗試）。

async function tryEditFinal(client: Client, doc: WithId<CrashGameDoc>) {
  if (!doc.channelId || !doc.messageId) return;
  try {
    // 局的訊息一定發在文字頻道（要 fetch 回原訊息改成結算畫面）
    const channel = (await client.channels.fetch(
      doc.channelId,
    )) as GuildTextBasedChannel | null;
    if (!channel) return;
    const msg = await channel.messages.fetch(doc.messageId);
    if (!msg) return;
    const after = await client.userCoinsCollection.findOne({
      userId: doc.userId,
      guildId: doc.guildId,
    });
    const balance = after?.totalCoins || 0;
    const payload = await buildSettledPayload(
      {
        ...doc,
        startedAt: +doc.startedAt,
        bustAt: +doc.bustAt,
      },
      { username: doc.username, balance },
    );
    await msg.edit(payload);
  } catch (e) {
    logger.debug(
      `[CR] cleanup edit msg failed game=${doc.gameId}: ${errMessage(e)}`);
  }
}

async function sweepOnce(client: Client) {
  if (!client.crashGamesCollection) return { recovered: 0 };

  const now = new Date();
  const cursor = client.crashGamesCollection.find({
    status: "playing",
    bustAt: { $lt: now },
  });

  let recovered = 0;
  while (await cursor.hasNext()) {
    const g = await cursor.next();
    // hasNext() 已經確認還有文件，next() 不會回 null
    if (!g) break;

    // 把 Date 轉回 epoch ms 給 engine
    const stateForEngine = {
      ...g,
      startedAt: +g.startedAt,
      bustAt: +g.bustAt,
      autocashoutAt: g.autocashoutAt != null ? +g.autocashoutAt : null,
    };
    // 查詢條件就是 status: "playing"，settleRetroactive 只有在非 playing 時才會回 null
    const settled = settleRetroactive(stateForEngine) as CrashSettled;

    // atomic CAS
    const result = await client.crashGamesCollection.findOneAndUpdate(
      { _id: g._id, status: "playing" },
      {
        $set: {
          status: "settled",
          result: settled.result,
          cashoutAt: settled.cashoutAt,
          payout: settled.payout,
          recovered: true,
          updatedAt: new Date(),
          // result 與 cashoutAt 的相關性（cashout 一定有時間、crashed 一定是 null）
          // 只在執行期成立，文件型別是判別聯集，整包 $set 落不進任何一支
        } as MatchKeysAndValues<CrashGameDoc>,
      },
      { returnDocument: "after" },
    );
    const finalDoc = result;
    if (!finalDoc || finalDoc.status !== "settled") continue;

    if (settled.payout > 0) {
      await grantCoins(client, {
        userId: g.userId,
        guildId: g.guildId,
        username: g.username,
        amount: settled.payout,
        source: "payout",
        meta: {
          game: "crash",
          result: settled.result,
          gameId: g.gameId,
          bet: g.bet,
          autocashout: g.autocashout,
          cashoutAt: settled.cashoutAt,
          bust: g.bust,
          recovered: true,
        },
      });
    }

    await tryEditFinal(client, finalDoc);

    await notifyAbandon(client, g.userId, {
      game: "crash",
      kind: settled.payout > 0 ? "cashout" : "bust",
      amount: settled.payout,
      detail:
        settled.payout > 0 && settled.cashoutAt
          ? `自動收手 ×${settled.cashoutAt}`
          : undefined,
    });

    recovered += 1;
    logger.debug(
      `[CR] 修復未完成局 user=${g.userId} game=${g.gameId} result=${settled.result} payout=${settled.payout}`);
  }
  return { recovered };
}

async function crashCleanupScheduler(client: Client) {
  const cfg = casino?.crash || {};
  if (cfg.enabled === false) return;

  // 啟動時先掃一次，把重啟前留下的局收尾
  sweepOnce(client).catch((err) => {
    logger.warn(`[CR] 初次清理失敗：${err.message}`);
  });

  registerCron(client, {
    name: "casino.crash.cleanup",
    label: "火箭遺失局清理",
    schedule: "* * * * *",
    runner: () => sweepOnce(client),
  });
}

export = crashCleanupScheduler;
