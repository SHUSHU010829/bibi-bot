import { registerCron } from "../../utils/cronRegistry";
import { DateTime } from "luxon";
import { AttachmentBuilder } from "discord.js";

import { weeklyReport } from "../../config";
import buildWeeklyReport = require("../../utils/buildWeeklyReport");
import generateWeeklyReportCard = require("../../utils/generateWeeklyReportCard");
import type { Client, SendableChannels } from "discord.js";
import { channelTargets } from "../../features/guildSettings/service";
import logger = require("../../utils/logger");

async function runReports(client: Client) {
  let sent = 0;
  for (const { guildId, channelId } of channelTargets(client, "weeklyReport")) {
    await runReport(client, guildId, channelId)
      .then((r) => (sent += r.sent ? 1 : 0))
      .catch((e) => logger.error(`weeklyReport: guild=${guildId} 發送失敗：${e}`));
  }
  return { sent };
}

async function runReport(client: Client, guildId: string, channelId: string) {
  const channel = client.channels.cache.get(channelId) as SendableChannels | undefined;
  if (!channel) {
    logger.error(`weeklyReport: 找不到頻道 ${channelId}`);
    return { sent: false, reason: "channel_not_found" };
  }

  const tz = weeklyReport.timezone || "Asia/Taipei";
  const report = await buildWeeklyReport(client, { guildId, timezone: tz });

  // 補上 username（先從 cache 嘗試）
  const guild = client.guilds.cache.get(guildId);
  const enrichedTop = await Promise.all(
    report.topXp.map(async (t) => {
      const m =
        guild?.members.cache.get(t.userId) ||
        (await guild?.members.fetch(t.userId).catch(() => null));
      return {
        ...t,
        username: m?.displayName || m?.user?.username || `<@${t.userId}>`,
      };
    })
  );

  const now = DateTime.now().setZone(tz);
  const weekRangeLabel = `${now.minus({ days: 7 }).toFormat("MM/dd")} – ${now.toFormat("MM/dd")}`;

  const buf = await generateWeeklyReportCard({
    topXp: enrichedTop,
    totalXp: report.totalXp,
    levelUpCount: report.levelUpCount,
    checkinCount: report.checkinCount,
    weekRangeLabel,
  });

  const fileName = `weekly-${now.toFormat("yyyyMMdd")}.png`;
  const attachment = new AttachmentBuilder(buf, { name: fileName });

  await channel.send({
    content: `📈 本週等級週報出爐！`,
    files: [attachment],
  });
  return { sent: true, totalXp: report.totalXp, levelUpCount: report.levelUpCount };
}

function weeklyReportScheduler(client: Client) {
  if (!weeklyReport?.enabled) return;

  registerCron(client, {
    name: "report.weekly",
    label: "等級週報",
    schedule: weeklyReport.cronSchedule || "0 21 * * 0",
    timezone: weeklyReport.timezone || "Asia/Taipei",
    runner: () => runReports(client),
  });
}

export = weeklyReportScheduler;
