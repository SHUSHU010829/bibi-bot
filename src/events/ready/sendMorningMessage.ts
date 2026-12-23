import "colors";

import { registerCron } from "../../utils/cronRegistry";

import { normalChannelId, morningMessage } from "../../config";
import buildMorningPayload = require("../../utils/buildMorningPayload");
import type { Client, SendableChannels } from "discord.js";

async function sendMorning(client: Client) {
  const channel = client.channels.cache.get(normalChannelId) as SendableChannels | undefined;

  if (!channel) {
    console.log(`[ERROR] 早安訊息：無法找到目標頻道`.red);
    return { sent: false, reason: "channel_not_found" };
  }

  const { attachment } = await buildMorningPayload({
    timezone: morningMessage.timezone,
  });

  await channel.send({
    content: `早安！${morningMessage.emojis.yaa}`,
    files: [attachment],
  });
  return { sent: true };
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
