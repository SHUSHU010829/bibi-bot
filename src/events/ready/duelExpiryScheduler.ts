import { registerCron } from "../../utils/cronRegistry";
import {
ContainerBuilder,
  TextDisplayBuilder,
  MessageFlags
} from "discord.js";
import * as duelService from "../../features/mining/duelService";
import type { Client } from "discord.js";
import logger = require("../../utils/logger");

// 每分鐘掃逾時未回應的決鬥邀請：退回挑戰者賭注並更新訊息。

async function sweepOnce(client: Client) {
  if (!client.duelGamesCollection) return { expired: 0 };

  const now = new Date();
  const cursor = client.duelGamesCollection.find({
    status: "pending",
    expires_at: { $lte: now },
  });

  let expired = 0;
  while (await cursor.hasNext()) {
    const duel = await cursor.next();
    // hasNext() 已經確認還有文件，next() 不會回 null
    if (!duel) break;
    try {
      const didExpire = await duelService.expireDuel(client, duel);
      if (!didExpire) continue;

      if (duel.channel_id && duel.message_id) {
        const channel = await client.channels.fetch(duel.channel_id).catch(() => null);
        if (channel?.isTextBased?.()) {
          const message = await channel.messages
            .fetch(duel.message_id)
            .catch(() => null);
          if (message) {
            const container = new ContainerBuilder()
              .setAccentColor(0x95a5a6)
              .addTextDisplayComponents(
                new TextDisplayBuilder().setContent(
                  `# ⚔️ 決鬥逾時\n` +
                    `<@${duel.opponent_id}> 未在時間內回應，` +
                    `<@${duel.challenger_id}> 的賭注已退回。`,
                ),
              );
            await message
              .edit({
                components: [container],
                flags: MessageFlags.IsComponentsV2,
              })
              .catch(() => {});
          }
        }
      }
      expired += 1;
      logger.debug(`[DUEL] 逾時退款：duel=${duel.duel_id}`);
    } catch (e) {
      logger.error(`duel expiry handle ${duel.duel_id}: ${e}`);
    }
  }
  return { expired };
}

async function duelExpiryScheduler(client: Client) {
  registerCron(client, {
    name: "duel.expiry",
    label: "決鬥逾時退款",
    schedule: "* * * * *",
    runner: () => sweepOnce(client),
  });
}

export = duelExpiryScheduler;
