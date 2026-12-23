import {
  SlashCommandBuilder,
  InteractionContextType,
  MessageFlags,
} from "discord.js";

import { mining, shop } from "../../config";
import { buildBackpackView } from "../../features/shop/backpackView";
import { appendNav } from "../../features/playerStatus/statusNav";
import { displayNameOf } from "../../utils/memberRoles";
import type { BibiCommand } from "../../types/command";
import { errStack } from "../../utils/errorInfo";
import logger = require("../../utils/logger");

const command: BibiCommand = {
  ephemeral: true,
  data: new SlashCommandBuilder()
    .setName("背包")
    .setDescription("查看背包容量與道具：礦石、釣魚、農場、商店物品 🎒（加成請用 /狀態）")
    .setContexts(InteractionContextType.Guild),

  run: async (client, interaction) => {
    if (!mining?.enabled && !shop?.enabled) {
      return interaction.reply({
        content: "🔧 背包系統尚未啟動！",
        flags: MessageFlags.Ephemeral,
      });
    }

    await interaction.deferReply({ flags: MessageFlags.Ephemeral });

    try {
      const view = await buildBackpackView(client, {
        userId: interaction.user.id,
        guildId: interaction.guildId as string,
        member: interaction.member,
        displayName:
          displayNameOf(
            interaction.member,
            interaction.user.displayName || interaction.user.username,
          ),
      });

      appendNav(view, interaction.user.id, "backpack");
      await interaction.editReply(view);
    } catch (error) {
      logger.error(`/背包:\n${error}\n${errStack(error)}`);
      await interaction.editReply("🔧 查看背包失敗，請呼叫舒舒！").catch(() => {});
    }
  },
};

export = command;
