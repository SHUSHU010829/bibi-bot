// 樂透期中提醒 cron 掃描器,每小時整點掃一次。

import "colors";
import { registerCron } from "../../utils/cronRegistry";

import { casino } from "../../config";
import { processReminders } from "../../features/casino/lottery/reminderAnnouncer";
import type { Client } from "discord.js";

function lotteryReminderScheduler(client: Client) {
  const cfg = casino?.lottery;
  if (!cfg?.enabled) return;
  if (cfg.reminders?.enabled === false) return;

  registerCron(client, {
    name: "lottery.reminder",
    label: "樂透期中提醒",
    schedule: cfg.reminderCron || "0 * * * *",
    timezone: cfg.timezone || "Asia/Taipei",
    runner: () => processReminders(client),
  });
}

export = lotteryReminderScheduler;
