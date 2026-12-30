import { MessageFlags } from "discord.js";
import type { Client, SendableChannels } from "discord.js";

import { developersId } from "../../config";
import { errMessage } from "../../utils/errorInfo";
import { guildChannelId, guildIdsWithModule, isHomeGuild } from "../guildSettings/service";
import { activeReports, markDigested, needsDigest } from "./reportService";
import { buildDigestContainer } from "./reportView";
import logger = require("../../utils/logger");

/** 有設定頻道就發頻道；主伺服器沒設定時私訊開發者。 */
async function digestTarget(client: Client, guildId: string): Promise<SendableChannels | null> {
  const channelId = guildChannelId(guildId, "supportReports");
  if (channelId) return (await client.channels.fetch(channelId)) as SendableChannels | null;
  if (!isHomeGuild(guildId) || !developersId[0]) return null;
  return (await client.users.fetch(developersId[0])).createDM();
}

export async function sendDigests(client: Client): Promise<{ sent: number }> {
  let sent = 0;
  for (const guildId of guildIdsWithModule(client, "support")) {
    try {
      const reports = await activeReports(client, guildId);
      if (!needsDigest(reports)) continue;
      const target = await digestTarget(client, guildId);
      if (!target) {
        logger.warn(`[Support] 伺服器 ${guildId} 有回報但沒有地方可以送彙整`);
        continue;
      }
      const at = new Date();
      await target.send({
        components: [buildDigestContainer(reports)],
        flags: MessageFlags.IsComponentsV2,
        allowedMentions: { parse: [] },
      });
      await markDigested(client, reports, at);
      sent++;
    } catch (err) {
      logger.error(`[Support] 伺服器 ${guildId} 的回報彙整送出失敗：${errMessage(err)}`);
    }
  }
  return { sent };
}
