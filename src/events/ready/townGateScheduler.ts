// 鎮口怪事：每 5 分鐘看一次該不該開場、該不該公布結果，重啟後也接得回來。
import { MessageFlags, RESTJSONErrorCodes } from "discord.js";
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
    const message = await channel
      .send({ components: [buildEvent(doc)], flags: MessageFlags.IsComponentsV2 })
      .catch((e) => logger.warn(`gate ${doc.event_id} 開場訊息: ${e.message}`));
    if (!message) {
      await gate.discard(client, doc.event_id);
      continue;
    }
    // 記不到訊息就收回，下一輪再補發同一場
    await gate.attachMessage(client, doc.event_id, message.id).catch(async (e) => {
      logger.error(`gate ${doc.event_id} 記錄訊息: ${e}`);
      await message.delete().catch(() => {});
    });
  }
}

async function publishResults(client: Client): Promise<void> {
  await gate.settleDue(client);
  for (const doc of await gate.unpublished(client)) {
    const channel = await client.channels.fetch(doc.channelId).catch(() => null);
    if (!channel?.isTextBased()) continue;
    try {
      await channel.messages.edit(doc.messageId!, {
        components: [buildResult(doc)],
        flags: MessageFlags.IsComponentsV2,
        allowedMentions: { parse: [] },
      });
    } catch (error) {
      logger.warn(`gate ${doc.event_id} 公布結果: ${error}`);
      // 訊息被刪掉了，重試也沒用
      if ((error as { code?: number }).code !== RESTJSONErrorCodes.UnknownMessage) continue;
    }
    await gate.markPublished(client, doc.event_id);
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
