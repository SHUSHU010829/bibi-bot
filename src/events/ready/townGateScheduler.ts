// 鎮口怪事：每 5 分鐘看一次該不該開場、該不該公布結果，重啟後也接得回來。
import { MessageFlags } from "discord.js";
import type { Client } from "discord.js";
import { townGate } from "../../config";
import { channelTargets } from "../../features/guildSettings/service";
import { isTownLive } from "../../features/town/access";
import * as gate from "../../features/town/gate/gateService";
import { buildEvent, buildResult } from "../../features/town/gate/gateView";
import { registerCron } from "../../utils/cronRegistry";
import logger = require("../../utils/logger");

async function openRounds(client: Client): Promise<void> {
  for (const { guildId, channelId } of channelTargets(client, "townGate")) {
    const channel = await client.channels.fetch(channelId).catch(() => null);
    if (!channel?.isSendable() || !("guildId" in channel) || channel.guildId !== guildId) continue;
    const doc = await gate.open(client, guildId, channelId);
    if (!doc) continue;
    try {
      const message = await channel.send({ components: [buildEvent(doc)], flags: MessageFlags.IsComponentsV2 });
      await gate.attachMessage(client, doc.event_id, message.id);
    } catch (error) {
      logger.warn(`gate ${doc.event_id} 開場訊息: ${error}`);
      await gate.discard(client, doc.event_id);
    }
  }
}

async function publishResults(client: Client): Promise<void> {
  for (const result of await gate.settleDue(client)) {
    const { channelId, messageId, event_id } = result.doc;
    const channel = await client.channels.fetch(channelId).catch(() => null);
    if (!channel?.isTextBased() || !messageId) continue;
    await channel.messages
      .edit(messageId, { components: [buildResult(result)], flags: MessageFlags.IsComponentsV2, allowedMentions: { parse: [] } })
      .catch((e) => logger.warn(`gate ${event_id} 公布結果: ${e.message}`));
  }
}

export = (client: Client) => {
  if (!townGate.enabled || process.env.TEST_BOT === "true") return;
  registerCron(client, {
    name: "town-gate",
    label: "鎮口怪事",
    schedule: "*/5 * * * *",
    timezone: townGate.timezone,
    maxConsecutiveErrors: Infinity,
    runner: async () => {
      if (!isTownLive()) return;
      await publishResults(client);
      await openRounds(client);
    },
  });
};
