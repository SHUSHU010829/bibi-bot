import { registerCron } from "../../utils/cronRegistry";
import { rssWeeklySchedule } from "../../config";
import { ensureUpcomingWeeklyThread } from "../../features/rssWeeklyThreads/threadScheduler";
import type { Client } from "discord.js";
import logger = require("../../utils/logger");

async function rssWeeklyScheduler(client: Client) {
  if (!rssWeeklySchedule?.enabled) {
    logger.debug(`周表討論串已停用（config.rssWeeklySchedule.enabled = false）`);
    return;
  }

  registerCron(client, {
    name: "rssWeeklyThreads.create",
    label: "周表預建討論串（每週三）",
    schedule: rssWeeklySchedule.createThreadCron,
    timezone: rssWeeklySchedule.timezone,
    runner: () => ensureUpcomingWeeklyThread(client),
  });
}

export = rssWeeklyScheduler;
