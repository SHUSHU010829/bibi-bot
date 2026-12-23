import {
  SlashCommandBuilder,
  MessageFlags,
  InteractionContextType,
} from "discord.js";

import { shop } from "../../config";
import { buildShopView } from "../../features/shop/shopView";
import type { BibiCommand } from "../../types/command";
import { errStack } from "../../utils/errorInfo";
import logger = require("../../utils/logger");

const command: BibiCommand = {
  data: new SlashCommandBuilder()
    .setName("商店")
    .setDescription("逛商店：買道具、加成藥水、顏色身份組、卡面風格 🛒")
    .setContexts(InteractionContextType.Guild)
    .toJSON(),

  run: async (client, interaction) => {
    if (!shop?.enabled) {
      return interaction.reply({
        content: "🔧 商店系統尚未啟動！",
        flags: MessageFlags.Ephemeral,
      });
    }

    await interaction.deferReply({ flags: MessageFlags.Ephemeral });

    try {
      const view = await buildShopView(0, 0, {
        client,
        userId: interaction.user.id,
        guildId: interaction.guildId ?? undefined,
      });
      await interaction.editReply(view);
    } catch (error) {
      logger.error(`/商店:\n${error}\n${errStack(error)}`);
      await interaction.editReply("🔧 商店開啟失敗，請呼叫舒舒！").catch(() => {});
    }
  },
};

export = command;
