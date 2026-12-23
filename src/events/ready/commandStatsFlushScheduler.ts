import { registerCron } from "../../utils/cronRegistry";
import { flush, pendingSize } from "../../utils/commandUsageTracker";
import { errMessage } from "../../utils/errorInfo";
import type { Client } from "discord.js";
import logger = require("../../utils/logger");

let exitHookInstalled = false;

async function commandStatsFlushScheduler(client: Client) {
  registerCron(client, {
    name: "commandStats.flush",
    label: "指令使用量 每 10 分鐘 flush",
    schedule: "*/10 * * * *",
    timezone: "Asia/Taipei",
    runner: async () => {
      const res = await flush(client);
      return res;
    },
  });

  if (!exitHookInstalled) {
    exitHookInstalled = true;
    // SIGINT/SIGTERM 收到後盡力 flush 一次；用 process.once 避免重複註冊。
    // 若其他 handler 直接呼叫 process.exit() 而沒等 Promise，這次寫入會掉，
    // 但下一輪 cron 仍會把後續累積寫進去，所以不致命。
    const handler = async () => {
      if (pendingSize() === 0) return;
      try {
        await flush(client);
      } catch (err) {
        logger.warn(`[CMD-STATS] exit flush 失敗：${errMessage(err)}`);
      }
    };
    process.once("SIGTERM", handler);
    process.once("SIGINT", handler);
  }
}

export = commandStatsFlushScheduler;
