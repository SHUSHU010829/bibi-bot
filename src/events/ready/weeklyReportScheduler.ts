import { registerCron } from "../../utils/cronRegistry";
import { DateTime } from "luxon";
import { AttachmentBuilder } from "discord.js";

import { weeklyReport } from "../../config";
import buildWeeklyReport = require("../../utils/buildWeeklyReport");
import generateWeeklyReportCard = require("../../utils/generateWeeklyReportCard");
import type { Client, GuildTextBasedChannel } from "discord.js";
import logger = require("../../utils/logger");

async function runReport(client: Client) {
  // 週報固定發在公會文字頻道（要讀 guildId 查週報資料）
  const channel = client.channels.cache.get(weeklyReport.channelId) as GuildTextBasedChannel | undefined;
  if (!channel) {
    logger.error(`weeklyReport: 找不到頻道 ${weeklyReport.channelId}`);
    return { sent: false, reason: "channel_not_found" };
  }

  const guildId = channel.guildId || channel.guild?.id;
  if (!guildId) return { sent: false, reason: "no_guild" };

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
  if (!weeklyReport.channelId) {
    logger.warn(`weeklyReport.enabled = true 但沒設 channelId，跳過`);
    return;
  }

  registerCron(client, {
    name: "report.weekly",
    label: "等級週報",
    schedule: weeklyReport.cronSchedule || "0 21 * * 0",
    timezone: weeklyReport.timezone || "Asia/Taipei",
    runner: () => runReport(client),
  });
}

export = weeklyReportScheduler;
