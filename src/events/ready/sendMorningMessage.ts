import { registerCron } from "../../utils/cronRegistry";

import { morningMessage } from "../../config";
import buildMorningPayload = require("../../utils/buildMorningPayload");
import type { Client, SendableChannels } from "discord.js";
import { channelTargets } from "../../features/guildSettings/service";
import logger = require("../../utils/logger");

async function sendMorning(client: Client) {
  const targets = channelTargets(client, "morning");
  if (targets.length === 0) return { sent: 0 };

  const { attachment } = await buildMorningPayload({
    timezone: morningMessage.timezone,
  });

  let sent = 0;
  for (const { guildId, channelId } of targets) {
    const channel = client.channels.cache.get(channelId) as SendableChannels | undefined;
    if (!channel) {
      logger.error(`早安訊息：找不到頻道 guild=${guildId} channel=${channelId}`);
      continue;
    }
    await channel
      .send({
        content: `早安！${morningMessage.emojis.yaa}`,
        files: [attachment],
      })
      .then(() => (sent += 1))
      .catch((e) => logger.error(`早安訊息發送失敗 guild=${guildId}：${e}`));
  }
  return { sent };
}

function sendMorningMessage(client: Client) {
  registerCron(client, {
    name: "morningMessage.send",
    label: "每日早安訊息",
    schedule: morningMessage.cronSchedule,
    timezone: morningMessage.timezone,
    runner: () => sendMorning(client),
  });
}

export = sendMorningMessage;
