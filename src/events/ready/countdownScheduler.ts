import { MessageFlags } from "discord.js";

import { registerCron } from "../../utils/cronRegistry";
import { countdown as cfg } from "../../config";
import * as countdownService from "../../features/countdown/countdownService";
import {
buildAnnouncementContainer,
  buildIntervalAnnouncementContainer,
  countdownMentions
} from "../../features/countdown/countdownView";
import type { Client, SendableChannels } from "discord.js";
import type { WithId } from "mongodb";
import type { CountdownDoc } from "../../types/db";
import logger = require("../../utils/logger");

async function markDone(
  client: Client,
  doc: WithId<CountdownDoc>,
  due: NonNullable<ReturnType<typeof countdownService.dueAnnouncement>>,
) {
  if (due.kind === "arrival") {
    await client.countdownsCollection.updateOne(
      { _id: doc._id },
      { $set: { finished: true, finishedAt: new Date() } },
    );
  } else {
    await client.countdownsCollection.updateOne(
      { _id: doc._id },
      { $addToSet: { announced: due.days } },
    );
  }
}

async function runCheck(client: Client) {
  const col = client.countdownsCollection;
  if (!col) return { skipped: "no_db" };

  const docs = await col
    .find({ finished: false, mode: { $ne: countdownService.MODE_INTERVAL } })
    .sort({ targetAt: 1 }).toArray();
  let posted = 0;

  for (const doc of docs) {
    const due = countdownService.dueAnnouncement(doc);
    if (!due) continue;

    const channel = (await client.channels.fetch(doc.channelId).catch(() => null)) as SendableChannels | null;
    if (channel?.isTextBased?.()) {
      await channel
        .send({
          components: [buildAnnouncementContainer(doc, due.kind, due.days)],
          flags: MessageFlags.IsComponentsV2,
          ...countdownMentions(doc),
        })
        .then(() => (posted += 1))
        .catch((e) =>
          logger.warn(`[COUNTDOWN] 播報失敗 ${doc._id}：${e?.message || e}`),
        );
    }
    // 頻道不存在也標記，避免每天對死頻道重試。
    await markDone(client, doc, due).catch((e) =>
      logger.warn(`[COUNTDOWN] 更新狀態失敗 ${doc._id}：${e?.message || e}`),
    );
  }

  return { posted, scanned: docs.length };
}

async function runIntervalTick(client: Client) {
  if (!client.countdownsCollection) return { skipped: "no_db" };

  const now = new Date();
  const docs = await countdownService.listDueIntervalReminders(client, now);
  let posted = 0;

  for (const doc of docs) {
    // 先領取再發送：頻道失效也會推進 nextAt，不會每分鐘對死頻道重試。
    const claim = await countdownService.claimIntervalReminder(client, doc, now);
    if (!claim || claim.skipped) continue;

    const channel = (await client.channels.fetch(doc.channelId).catch(() => null)) as SendableChannels | null;
    if (!channel?.isTextBased?.()) continue;
    await channel
      .send({
        components: [buildIntervalAnnouncementContainer(doc, claim)],
        flags: MessageFlags.IsComponentsV2,
        ...countdownMentions(doc),
      })
      .then(() => (posted += 1))
      .catch((e) =>
        logger.warn(`[COUNTDOWN] 期間提醒發送失敗 ${doc._id}：${e?.message || e}`),
      );
  }

  return { posted, scanned: docs.length };
}

async function countdownScheduler(client: Client) {
  if (!cfg?.enabled) {
    logger.debug(`[COUNTDOWN] 倒數提醒未啟用，跳過排程`);
    return;
  }
  registerCron(client, {
    name: "countdown.dailyCheck",
    label: "日期倒數里程碑播報",
    schedule: cfg.checkCron || "0 9 * * *",
    timezone: countdownService.TZ(),
    runner: () => runCheck(client),
  });
  registerCron(client, {
    name: "countdown.intervalTick",
    label: "期間定時提醒",
    schedule: cfg.interval?.tickCron || "* * * * *",
    timezone: countdownService.TZ(),
    runner: () => runIntervalTick(client),
    maxConsecutiveErrors: Infinity,
  });
}

export = Object.assign(countdownScheduler, {
  runCheck: runCheck,
  runIntervalTick: runIntervalTick,
});
