import { registerCron } from "../../utils/cronRegistry";
import { coinSystem } from "../../config";
import { flushAllBuffers } from "../../features/economy/chatRewardBuffer";
import type { Client } from "discord.js";
import logger = require("../../utils/logger");

// 每日 00:05 強制 flush 所有聊天 buffer，避免跨日 buffer 卡在低於 threshold 而沒入帳。
// 預設啟用；可由 coinSystem.chatBuffer.flushCron / timezone 覆寫排程。

async function chatBufferFlushScheduler(client: Client) {
  if (!coinSystem?.enabled) return;
  if (coinSystem?.chatBuffer?.enabled === false) return;

  const schedule = coinSystem?.chatBuffer?.flushCron || "5 0 * * *";
  const timezone = coinSystem?.chatBuffer?.timezone || "Asia/Taipei";

  registerCron(client, {
    name: "chatBuffer.flushAll",
    label: "聊天獎勵 buffer 每日強制 flush",
    schedule,
    timezone,
    runner: async () => {
      const res = await flushAllBuffers(client).catch((e) => {
        logger.error(`[CHAT-BUFFER] flushAll cron 失敗: ${e}`);
        return { flushed: 0, total: 0 };
      });
      if (res.flushed > 0) {
        logger.debug(
          `[CHAT-BUFFER] cron flush ${res.flushed} 位玩家，共 ${res.total.toLocaleString()} 幣`);
      }
      return res;
    },
  });
}

export = chatBufferFlushScheduler;
