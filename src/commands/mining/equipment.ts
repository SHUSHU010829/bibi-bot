import {
  SlashCommandBuilder,
  InteractionContextType,
  MessageFlags,
} from "discord.js";

import { mining } from "../../config";
import workshopView = require("../../features/workshop/workshopView");
import { displayNameOf } from "../../utils/memberRoles";
import type { BibiCommand } from "../../types/command";
import { errStack } from "../../utils/errorInfo";
import logger = require("../../utils/logger");

const CATEGORY_TO_TAB = {
  pickaxe: "craft",
  weapon: "craft",
  rod: "craft",
};

const command: BibiCommand = {
  ephemeral: true,
  data: new SlashCommandBuilder()
    .setName("裝備")
    .setDescription("打開工坊：查看裝備、合成、修復都在這裡 🛠️")
    .setContexts(InteractionContextType.Guild)
    .addStringOption((o) =>
      o
        .setName("分頁")
        .setDescription("直接跳到指定分頁；不填則開「裝備」分頁")
        .setRequired(false)
        .addChoices(
          { name: "裝備", value: "equipment" },
          { name: "合成", value: "craft" },
          { name: "修復", value: "repair" },
        ),
    ),

  run: async (client, interaction) => {
    await interaction.deferReply({ flags: MessageFlags.Ephemeral });

    try {
      if (!mining?.enabled || !client.miningProfilesCollection) {
        return interaction.editReply("🔧 挖礦系統尚未啟動！");
      }

      const tab = interaction.options.getString("分頁") || "equipment";
      const view = await workshopView.buildView(client, {
        userId: interaction.user.id,
        guildId: interaction.guildId as string,
        displayName:
          displayNameOf(
            interaction.member,
            interaction.user.displayName || interaction.user.username,
          ),
        tab,
      });
      await interaction.editReply(view);
    } catch (error) {
      logger.error(`/裝備:\n${error}\n${errStack(error)}`);
      await interaction.editReply("🔧 開工坊失敗，請呼叫舒舒！").catch(() => {});
    }
  },
};

export = Object.assign(command, {
  CATEGORY_TO_TAB,
});
