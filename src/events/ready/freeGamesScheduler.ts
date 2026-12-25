import { registerCron } from "../../utils/cronRegistry";

import config = require("../../config");
import { runFreeGamesJob, ensureIndexes } from "../../features/freeGames";
import { errMessage, errStack } from "../../utils/errorInfo";
import type { Client } from "discord.js";
import { channelTargets, getSettings, isModuleEnabled } from "../../features/guildSettings/service";
import logger = require("../../utils/logger");

async function freeGamesScheduler(client: Client) {
  const cfg = config.freeGames;

  if (!cfg) {
    logger.warn(`config.freeGames 不存在,喜加一推播未啟用`);
    return;
  }

  const enabledByEnv = process.env.FREE_GAMES_ENABLED !== "false";
  if (!cfg.enabled || !enabledByEnv) {
    logger.debug(`喜加一推播未啟用 (config.enabled=${cfg.enabled})`);
    return;
  }

  // 主伺服器沒有在設定頁改過時沿用環境變數
  const homeChannelId =
    process.env.DISCORD_FREE_GAMES_CHANNEL_ID ||
    process.env.DISCORD_DEALS_CHANNEL_ID ||
    cfg.channelId;
  const resolveChannelIds = () => {
    const ids = channelTargets(client, "freeGames").map((t) => t.channelId);
    const homeUntouched = getSettings(config.serverId).channels?.freeGames === undefined;
    if (homeChannelId && homeUntouched && isModuleEnabled(config.serverId, "freeGames")) {
      ids.unshift(homeChannelId);
    }
    return ids;
  };

  if (client.freeGamesCollection) {
    await ensureIndexes(client.freeGamesCollection);
  }

  // 來源:GamerPower API (https://www.gamerpower.com/api-read)
  // 同一個 base URL 帶不同 platform query 即可,留 env 給未來想換 mirror
  const apiUrl = process.env.FREE_GAMES_API_URL || cfg.apiUrl || undefined;
  const platforms = [
    { platform: "epic", enabled: cfg.platforms?.epic !== false, apiUrl },
    { platform: "steam", enabled: cfg.platforms?.steam !== false, apiUrl },
  ].filter((p) => p.enabled);

  const cronSchedule =
    process.env.FREE_GAMES_CRON || cfg.cronSchedule || "30 */6 * * *";
  const timezone = cfg.timezone || "Asia/Taipei";

  const runOnce = async () => {
    const results: {
      platform: string;
      ok: boolean;
      result?: Awaited<ReturnType<typeof runFreeGamesJob>> | null;
      error?: string;
    }[] = [];
    for (const p of platforms) {
      try {
        const r = await runFreeGamesJob({
          client,
          channelIds: resolveChannelIds(),
          config: cfg,
          platform: p.platform,
          apiUrl: p.apiUrl,
          dryRun: process.env.FREE_GAMES_DRY_RUN === "true",
        });
        results.push({ platform: p.platform, ok: true, result: r ?? null });
      } catch (error) {
        logger.error(
          `喜加一 job 例外 [${p.platform}]:\n${errStack(error) || errMessage(error)}`
            );
        results.push({ platform: p.platform, ok: false, error: String(errMessage(error) || error) });
      }
    }
    return { platforms: results };
  };

  if (process.env.FREE_GAMES_RUN_ON_START === "true") {
    runOnce();
  }

  registerCron(client, {
    name: "freeGames.push",
    label: "Epic / Steam 免費遊戲推送",
    schedule: cronSchedule,
    timezone,
    runner: runOnce,
  });
}

export = freeGamesScheduler;
