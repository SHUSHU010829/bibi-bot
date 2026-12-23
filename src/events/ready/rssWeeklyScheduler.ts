import "colors";

import { registerCron } from "../../utils/cronRegistry";
import { rssWeeklySchedule } from "../../config";
import { ensureUpcomingWeeklyThread } from "../../features/rssWeeklyThreads/threadScheduler";
import type { Client } from "discord.js";

async function rssWeeklyScheduler(client: Client) {
  if (!rssWeeklySchedule?.enabled) {
    console.log(`[INFO] 周表討論串已停用（config.rssWeeklySchedule.enabled = false）`.gray);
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
