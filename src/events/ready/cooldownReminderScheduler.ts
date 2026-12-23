// 打工 / 挖礦到點通知掃描器：每分鐘掃一次到期未通知的訂閱並 DM 提醒。

import "colors";
import { registerCron } from "../../utils/cronRegistry";

import { work, mining, dungeon } from "../../config";
import * as reminder from "../../features/reminders/cooldownReminderService";
import type { Client } from "discord.js";

function cooldownReminderScheduler(client: Client) {
  // 三個系統都沒開就不需要這個排程
  if (!work?.enabled && !mining?.enabled && !dungeon?.enabled) return;

  registerCron(client, {
    name: "reminders.cooldown",
    label: "打工/挖礦到點通知",
    schedule: "* * * * *",
    runner: () => reminder.scanAndNotify(client),
  });
}

export = cooldownReminderScheduler;
