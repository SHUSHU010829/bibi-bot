import {
  SlashCommandBuilder,
  MessageFlags,
  InteractionContextType,
} from "discord.js";

import notifySettingsView = require("../../features/notify/notifySettingsView");
import type { BibiCommand } from "../../types/command";
import { errStack } from "../../utils/errorInfo";
import logger = require("../../utils/logger");

const command: BibiCommand = {
  subcommandOnly: true,
  ephemeral: true,
  data: new SlashCommandBuilder()
    .setName("通知設定")
    .setDescription("集中管理你的私訊提醒：總開關、挖礦／打工／火箭到點、任務完成 🔔")
    .setContexts(InteractionContextType.Guild),

  run: async (client, interaction) => {
    await interaction.deferReply({ flags: MessageFlags.Ephemeral });

    try {
      const container = await notifySettingsView.buildContainer(
        client,
        interaction.user.id,
        interaction.guildId as string
      );

      await interaction.editReply({
        components: [container],
        flags: MessageFlags.IsComponentsV2 | MessageFlags.Ephemeral,
      });
    } catch (error) {
      logger.error(`/通知設定:\n${error}\n${errStack(error)}`);
      await interaction
        .editReply("🔧 通知設定載入失敗，請呼叫舒舒！")
        .catch(() => {});
    }
  },
};

export = command;
