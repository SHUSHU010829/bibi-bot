import {
  SlashCommandBuilder,
  MessageFlags,
  InteractionContextType,
} from "discord.js";

import userSettingsView = require("../../features/settings/userSettingsView");
import type { BibiCommand } from "../../types/command";
import { errStack } from "../../utils/errorInfo";
import logger = require("../../utils/logger");

const command: BibiCommand = {
  subcommandOnly: true,
  ephemeral: true,
  data: new SlashCommandBuilder()
    .setName("個人設定")
    .setDescription("管理 dashboard 公開頁面顯示等個人偏好 ⚙️")
    .setContexts(InteractionContextType.Guild),

  run: async (client, interaction) => {
    await interaction.deferReply({ flags: MessageFlags.Ephemeral });

    try {
      const container = await userSettingsView.buildContainer(
        client,
        interaction.user.id,
        interaction.guildId as string,
      );

      await interaction.editReply({
        components: [container],
        flags: MessageFlags.IsComponentsV2 | MessageFlags.Ephemeral,
      });
    } catch (error) {
      logger.error(`/個人設定:\n${error}\n${errStack(error)}`);
      await interaction
        .editReply("🔧 個人設定載入失敗，請呼叫舒舒！")
        .catch(() => {});
    }
  },
};

export = command;
