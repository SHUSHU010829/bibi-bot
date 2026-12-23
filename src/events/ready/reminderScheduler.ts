import { registerCron } from "../../utils/cronRegistry";
import { reminder as cfg } from "../../config";
import * as service from "../../features/reminder/reminderService";
import * as notifier from "../../features/reminder/reminderNotifier";
import { TZ } from "../../features/reminder/timeParser";
import type { Client } from "discord.js";
import logger = require("../../utils/logger");

async function runTick(client: Client, now = new Date()) {
  if (!client.reminderJobsCollection) return { skipped: "no_db" };

  const jobs = await service.listDueJobs(client, now);
  let delivered = 0;

  for (const job of jobs) {
    // 先領取（原子刪除）再發送：私訊失敗也不會每分鐘重試同一則。
    const result = await service.processJob(client, job, now).catch((e) => {
      logger.warn(`[REMINDER] 任務處理失敗 ${job._id}：${e?.message || e}`);
      return null;
    });
    if (!result) continue;

    if (result.type === "deliver") {
      if (await notifier.sendDelivery(client, result)) delivered += 1;
    } else if (result.type === "advanced" && result.reminder.kind === service.KIND_GROUP) {
      await notifier.announceGroup(client, result.reminder, result.previousDueAt);
      await notifier.refreshGroupMessage(client, result.reminder, result.ended ? "ended" : "active");
    }
  }

  return { delivered, scanned: jobs.length };
}

async function reminderScheduler(client: Client) {
  if (!cfg?.enabled) {
    logger.debug(`[REMINDER] 提醒事項未啟用，跳過排程`);
    return;
  }
  registerCron(client, {
    name: "reminder.tick",
    label: "提醒事項（私訊 / 揪團）",
    schedule: cfg.tickCron || "* * * * *",
    timezone: TZ(),
    runner: () => runTick(client),
    maxConsecutiveErrors: Infinity,
  });
}

export = Object.assign(reminderScheduler, {
  runTick: runTick,
});
