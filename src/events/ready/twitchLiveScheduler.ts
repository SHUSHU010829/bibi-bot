import { registerCron } from "../../utils/cronRegistry";

import config = require("../../config");
import { runTwitchLiveJob, ensureIndexes } from "../../features/twitch";
import { errMessage, errStack } from "../../utils/errorInfo";
import type { Client } from "discord.js";
import logger = require("../../utils/logger");

async function twitchLiveScheduler(client: Client) {
  const cfg = config.twitch;

  if (!cfg) {
    logger.warn(`config.twitch 不存在，Twitch 開台通知未啟用`);
    return;
  }

  const enabledByEnv = process.env.TWITCH_LIVE_ENABLED !== "false";
  if (!cfg.enabled || !enabledByEnv) {
    logger.debug(`Twitch 開台通知未啟用 (config.enabled=${cfg.enabled})`);
    return;
  }

  if (!process.env.TWITCH_CLIENT_ID || !process.env.TWITCH_CLIENT_SECRET) {
    logger.error(
      `Twitch 開台通知：TWITCH_CLIENT_ID / TWITCH_CLIENT_SECRET 未設定`);
    return;
  }

  const channelId =
    process.env.DISCORD_TWITCH_CHANNEL_ID || cfg.channelId;
  if (!channelId) {
    logger.error(
      `Twitch 開台通知：DISCORD_TWITCH_CHANNEL_ID / config.twitch.channelId 未設定`
        );
    return;
  }

  // 允許用 env 覆寫要追蹤的 streamer (逗號分隔)
  const envStreamers = (process.env.TWITCH_STREAMERS || "")
    .split(",")
    .map((s) => s.trim())
    .filter(Boolean);
  const streamers = envStreamers.length > 0 ? envStreamers : cfg.streamers || [];

  if (!streamers.length) {
    logger.error(`Twitch 開台通知：沒有設定任何 streamer`);
    return;
  }

  if (client.twitchLiveStateCollection) {
    await ensureIndexes(client.twitchLiveStateCollection);
  }

  const cronSchedule =
    process.env.TWITCH_LIVE_CRON || cfg.cronSchedule || "*/1 * * * *";
  const timezone = cfg.timezone || "Asia/Taipei";

  const runOnce = async () => {
    try {
      const r = await runTwitchLiveJob({
        client,
        channelId,
        config: { ...cfg, streamers },
        dryRun: process.env.TWITCH_LIVE_DRY_RUN === "true",
      });
      return r ?? null;
    } catch (error) {
      logger.error(
        `Twitch 開台通知例外:\n${errStack(error) || errMessage(error)}`);
      throw error;
    }
  };

  if (process.env.TWITCH_LIVE_RUN_ON_START === "true") {
    runOnce().catch(() => {});
  }

  registerCron(client, {
    name: "twitch.liveCheck",
    label: "Twitch 上線檢查",
    schedule: cronSchedule,
    timezone,
    runner: runOnce,
  });
}

export = twitchLiveScheduler;
