import { SlashCommandBuilder, InteractionContextType, MessageFlags } from "discord.js";

import { canUseTown } from "../../features/town/access";
import * as apService from "../../features/town/apService";
import { buildPanel } from "../../features/town/panelView";
import { unlocks } from "../../features/town/unlocks";
import { openTrip } from "../../features/town/sortie/sortieService";
import { hasRecruiting } from "../../features/town/expedition/expeditionService";
import { errorContainer, notOpenContainer, v2 } from "../../features/town/uiCommon";
import type { BibiCommand } from "../../types/command";
import { errStack } from "../../utils/errorInfo";
import logger = require("../../utils/logger");

const command: BibiCommand = {
  channelBuckets: ["general", "mining", "fishing"],
  data: new SlashCommandBuilder()
    .setName("鎮")
    .setDescription("逼逼鎮 🏘️ 看行動力、安排今天的行程")
    .setContexts(InteractionContextType.Guild),

  run: async (client, interaction) => {
    await interaction.deferReply({ flags: MessageFlags.Ephemeral });

    try {
      if (!canUseTown(interaction.user.id)) {
        return interaction.editReply(v2(notOpenContainer()));
      }
      const actor = {
        userId: interaction.user.id,
        guildId: interaction.guildId as string,
        member: interaction.member,
      };
      const status = await apService.getStatus(client, actor);
      const hasOpenTrip = !!(await openTrip(client, actor));
      const unlock = await unlocks(client, actor.userId, actor.guildId);
      const recruiting = unlock.expedition && (await hasRecruiting(client, actor.guildId, actor.userId));
      await interaction.editReply(v2(buildPanel(interaction.user.id, status, { hasOpenTrip, recruiting, unlock })));
    } catch (error) {
      logger.error(`/鎮:\n${error}\n${errStack(error)}`);
      await interaction
        .editReply(v2(errorContainer("打不開面板", "讀取資料時出錯了。", "請稍後再試一次。")))
        .catch(() => {});
    }
  },
};

export = command;
