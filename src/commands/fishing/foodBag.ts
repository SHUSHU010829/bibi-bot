import {
  SlashCommandBuilder,
  MessageFlags,
  InteractionContextType,
} from "discord.js";

import { fishing } from "../../config";
import foodBag = require("../../features/fishing/foodBag");
import foodBagView = require("../../features/fishing/foodBagView");
import { getOrCreate as getMiningProfile } from "../../features/mining/miningProfile";
import { appendNav } from "../../features/playerStatus/statusNav";
import type { BibiCommand } from "../../types/command";
import { errStack } from "../../utils/errorInfo";
import logger = require("../../utils/logger");

const command: BibiCommand = {
  ephemeral: true,
  channelBuckets: ["fishing", "farm"],
  data: new SlashCommandBuilder()
    .setName("食物")
    .setDescription("打開食物倉庫，查看囤的料理 + 食用 🥡")
    .setContexts(InteractionContextType.Guild),

  run: async (client, interaction) => {
    try {
      if (!fishing?.enabled || !client.miningProfilesCollection) {
        await interaction.deferReply({ flags: MessageFlags.Ephemeral });
        return interaction.editReply("🔧 釣魚／烹飪系統尚未啟動！");
      }

      await interaction.deferReply({ flags: MessageFlags.Ephemeral });

      const userId = interaction.user.id;
      const guildId = interaction.guildId as string;
      const profilePre = await getMiningProfile(client, userId, guildId);
      const sweepInfo = await foodBag.sweepSpoiled(client, userId, guildId, profilePre);
      const profile = sweepInfo.removed > 0
        ? await getMiningProfile(client, userId, guildId)
        : profilePre;

      const view = foodBagView.buildBagView({ userId, profile, sweepInfo });
      appendNav(view, userId, "food");
      await interaction.editReply(view);
    } catch (error) {
      logger.error(`/食物:\n${error}\n${errStack(error)}`);
      await interaction
        .editReply("🔧 食物倉庫查詢失敗，請呼叫舒舒！")
        .catch(() => {});
    }
  },
};

export = command;
