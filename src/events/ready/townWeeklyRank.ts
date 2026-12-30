// 週一結算上週的逼逼鎮排行、頒稱號；有設公告頻道才公告。
import { MessageFlags } from "discord.js";
import type { Client } from "discord.js";
import { town } from "../../config";
import { isTownLive } from "../../features/town/access";
import { awardLastWeek } from "../../features/town/ranks/rankService";
import { buildAward } from "../../features/town/ranks/rankView";
import { guildChannelId } from "../../features/guildSettings/service";
import { registerCron } from "../../utils/cronRegistry";
import logger = require("../../utils/logger");

export = (client: Client) => {
  registerCron(client, {
    name: "town-weekly-rank",
    label: "逼逼鎮週排行",
    schedule: "10 0 * * 1",
    timezone: town.timezone,
    runner: async () => {
      if (!isTownLive()) return;
      for (const guildId of await client.townProfilesCollection.distinct("guildId")) {
        const awarded = await awardLastWeek(client, guildId);
        const channelId = guildChannelId(guildId, "townRank");
        if (!awarded.length || !channelId) continue;
        const channel = await client.channels.fetch(channelId).catch(() => null);
        if (!channel?.isSendable() || !("guildId" in channel) || channel.guildId !== guildId) continue;
        await channel
          .send({ components: [buildAward(awarded)], flags: MessageFlags.IsComponentsV2 })
          .catch((e) => logger.warn(`town weekly rank 公告: ${e.message}`));
      }
    },
  });
};
