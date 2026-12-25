// 到期或中斷的遠征，每 10 分鐘收尾一次並在原頻道公告。
import { MessageFlags } from "discord.js";
import type { Client } from "discord.js";
import { registerCron } from "../../utils/cronRegistry";
import { sweep } from "../../features/town/expedition/expeditionService";
import { buildResult } from "../../features/town/expedition/expeditionView";
import logger = require("../../utils/logger");

export = (client: Client) => {
  registerCron(client, {
    name: "expedition-sweep",
    label: "遠征到期結算",
    schedule: "*/10 * * * *",
    maxConsecutiveErrors: Infinity,
    runner: async () => {
      for (const result of await sweep(client)) {
        const channel = await client.channels.fetch(result.doc.channelId).catch(() => null);
        if (!channel?.isSendable()) continue;
        const users = result.payouts.map((p) => p.userId);
        await channel
          .send({ components: [buildResult(result)], flags: MessageFlags.IsComponentsV2, allowedMentions: { users } })
          .catch((e) => logger.warn(`expedition ${result.doc.exp_id} 公告: ${e.message}`));
      }
    },
  });
};
