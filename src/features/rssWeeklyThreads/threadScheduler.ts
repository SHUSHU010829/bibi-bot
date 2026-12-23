import { rssWeeklySchedule } from "../../config";
import { nextWeekWindow } from "./weekWindow";
import { getOrCreateWeeklyThread } from "./threadManager";
import type { Client, TextChannel } from "discord.js";
import logger = require("../../utils/logger");

export const ensureUpcomingWeeklyThread = async (client: Client) => {
  const channel = client.channels.cache.get(
    rssWeeklySchedule.channelId,
  ) as TextChannel | undefined;
  if (!channel) {
    logger.error(
      `周表預建: 找不到頻道 ${rssWeeklySchedule.channelId}`);
    return { created: 0 };
  }
  const win = nextWeekWindow(rssWeeklySchedule.timezone);
  const thread = await getOrCreateWeeklyThread(channel, win, {
    autoArchiveMinutes: rssWeeklySchedule.threadAutoArchiveMinutes,
    reason: "周表預建（每週五觸發）",
  });
  return { created: thread ? 1 : 0, label: win.label };
};
