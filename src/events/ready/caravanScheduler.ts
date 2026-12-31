// 到出發時間的商隊，每 5 分鐘結算一次並在原頻道公告。
import { MessageFlags } from "discord.js";
import type { Client } from "discord.js";
import { registerCron } from "../../utils/cronRegistry";
import { recoverStuckCaravans, settleDue } from "../../features/town/caravan/caravanService";
import { buildResult } from "../../features/town/caravan/caravanView";
import logger = require("../../utils/logger");

export = (client: Client) => {
  registerCron(client, {
    name: "caravan-settle",
    label: "商隊結算",
    schedule: "*/5 * * * *",
    runner: async () => {
      const recovered = await recoverStuckCaravans(client);
      for (const result of [...recovered, ...(await settleDue(client))]) {
        const { doc } = result;
        const channel = await client.channels.fetch(doc.channelId).catch(() => null);
        if (!channel?.isSendable()) continue;
        const users = [doc.ownerId, ...doc.escorts.map((e) => e.userId), ...doc.raiders.map((r) => r.userId)];
        await channel
          .send({ components: [buildResult(result)], flags: MessageFlags.IsComponentsV2, allowedMentions: { users } })
          .catch((e) => logger.warn(`caravan ${doc.caravan_id} 公告: ${e.message}`));
      }
    },
  });
};
