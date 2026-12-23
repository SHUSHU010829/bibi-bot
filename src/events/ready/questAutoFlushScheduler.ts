import { registerCron } from "../../utils/cronRegistry";
import { questSystem } from "../../config";
import * as questService from "../../features/quests/questService";
import type { Client } from "discord.js";
import logger = require("../../utils/logger");

// 每天 23:50 Asia/Taipei 把所有「completed 但忘了領」的當日任務 fallback claim 一次，
// 避免跨期 reset 後獎勵直接消失。週常的 ready 也會一併被結算（因為 claimAll 不分 tier）。
async function questAutoFlushScheduler(client: Client) {
  if (!questSystem?.enabled) return;

  registerCron(client, {
    name: "quest.autoFlush",
    label: "任務每日 23:50 自動結算未領",
    schedule: "50 23 * * *",
    timezone: questSystem?.resetTimezone || "Asia/Taipei",
    runner: async () => {
      const res = await questService.autoFlushAllReady(client).catch((e) => {
        logger.error(`[QUEST] autoFlush cron 失敗: ${e}`);
        return { users: 0, total: 0 };
      });
      if (res.users > 0) {
        logger.debug(
          `[QUEST] 23:50 autoFlush ${res.users} 位玩家，共 ${res.total.toLocaleString()} 幣`);
      }
      return res;
    },
  });
}

export = questAutoFlushScheduler;
