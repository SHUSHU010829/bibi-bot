import { SlashCommandBuilder, InteractionContextType, MessageFlags } from "discord.js";

import { canUseTown } from "../../features/town/access";
import { openPanel } from "../../features/town/openPanel";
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
      await interaction.editReply(v2(await openPanel(client, actor)));
    } catch (error) {
      logger.error(`/鎮:\n${error}\n${errStack(error)}`);
      await interaction
        .editReply(v2(errorContainer("打不開面板", "讀取資料時出錯了。", "請稍後再試一次。")))
        .catch(() => {});
    }
  },
};

export = command;
