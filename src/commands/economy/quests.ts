import {
  SlashCommandBuilder,
  MessageFlags,
  InteractionContextType,
} from "discord.js";

import { questSystem } from "../../config";
import { buildQuestContainer } from "../../features/quests/questView";
import type { BibiCommand } from "../../types/command";
import { errStack } from "../../utils/errorInfo";
import logger = require("../../utils/logger");

const command: BibiCommand = {
  ephemeral: true,
  data: new SlashCommandBuilder()
    .setName("逼幣任務")
    .setDescription("查看每日／週常任務進度 📜")
    .setContexts(InteractionContextType.Guild),

  run: async (client, interaction) => {
    await interaction.deferReply({ flags: MessageFlags.Ephemeral });

    try {
      if (!questSystem?.enabled) {
        return interaction.editReply("🔧 任務系統尚未啟動！");
      }
      if (!client.questProgressCollection) {
        return interaction.editReply("🔧 任務系統尚未啟動，請聯絡舒舒！");
      }

      const container = await buildQuestContainer(
        client,
        interaction.user.id,
        interaction.guildId as string,
      );

      await interaction.editReply({
        components: [container],
        flags: MessageFlags.IsComponentsV2 | MessageFlags.Ephemeral,
      });
    } catch (error) {
      logger.error(`/逼幣任務:\n${error}\n${errStack(error)}`);
      await interaction
        .editReply("🔧 任務查詢失敗，請呼叫舒舒！")
        .catch(() => {});
    }
  },
};

export = command;
