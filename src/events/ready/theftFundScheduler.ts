import {
ContainerBuilder,
  TextDisplayBuilder,
  MessageFlags
} from "discord.js";
import { registerCron } from "../../utils/cronRegistry";
import { theft } from "../../config";
import * as theftService from "../../features/theft/theftService";
import * as theftBoard from "../../features/theft/theftBoard";
import type { Client, SendableChannels } from "discord.js";
import { guildChannelId, guildIdsWithModule } from "../../features/guildSettings/service";
import logger = require("../../utils/logger");

// 每週結算治安基金：發給本週逮捕人數最多的獵人，並在通緝廣播頻道公告。
async function payoutAll(client: Client) {
  if (!theft?.fund?.enabled) return { paid: 0 };
  let paid = 0;
  for (const guildId of guildIdsWithModule(client, "theft")) {
    const res = await payoutOnce(client, guildId).catch((e) => {
      logger.error(`[THEFT] 治安基金結算失敗 guild=${guildId}: ${e}`);
      return null;
    });
    if (res?.paid) paid += 1;
  }
  return { paid };
}

async function payoutOnce(client: Client, guildId: string) {
  const res = await theftService.payoutWeeklyFund(client, guildId);
  if (res?.paid) {
    const medals = ["🥇", "🥈", "🥉", "4️⃣", "5️⃣"];
    const rankLines = res.winners
      .map(
        (w) =>
          `${medals[w.rank - 1] || `${w.rank}.`} <@${w.userId}> — 逮捕 **${w.hunts}** 名、賞金收入 **${w.earned.toLocaleString()}** 🪙\n` +
          `　　　　瓜分治安基金 **+${w.amount.toLocaleString()}** 🪙`
      )
      .join("\n");
    const container = new ContainerBuilder()
      .setAccentColor(0xf1c40f)
      .addTextDisplayComponents(
        new TextDisplayBuilder().setContent(
          `# 🏆 本週賞金獵人榜！\n` +
            `本週前 ${res.winners.length} 名獵人依名次瓜分整池**治安基金 ${res.pool.toLocaleString()}** 🪙：\n\n` +
            rankLines
        )
      )
      .addTextDisplayComponents(
        new TextDisplayBuilder().setContent("-# 治安基金由被逮贖罪金與自首保釋金累積 · 下週再戰")
      );
    const channelId = guildChannelId(guildId, "theft");
    const ch = channelId
      ? ((await client.channels.fetch(channelId).catch(() => null)) as SendableChannels | null)
      : null;
    await ch?.send({ components: [container], flags: MessageFlags.IsComponentsV2 }).catch(() => {});
    logger.info(
      `[THEFT] 治安基金週結算：pool=${res.pool} winners=${res.winners.map((w) => `${w.userId}(+${w.amount})`).join(",")}`);
  }
  await theftBoard.refresh(client, guildId);
  return res || { paid: false };
}

async function theftFundScheduler(client: Client) {
  registerCron(client, {
    name: "theft.fund.weekly",
    label: "治安基金週結算",
    schedule: theft?.fund?.payoutCron || "0 21 * * 0",
    runner: () => payoutAll(client),
  });
}

export = theftFundScheduler;
