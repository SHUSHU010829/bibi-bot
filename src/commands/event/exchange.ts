import "colors";
import {
  SlashCommandBuilder,
  MessageFlags,
  InteractionContextType,
} from "discord.js";
import eventExchangeService = require("../../features/event/eventExchangeService");
import { buildExchangeView } from "../../features/event/eventExchangeView";
import type { BibiCommand } from "../../types/command";
import { errStack } from "../../utils/errorInfo";

const command: BibiCommand = {
  data: new SlashCommandBuilder()
    .setName("兌換所")
    .setDescription("用活動限定魚兌換限定獎勵 🎣")
    .setContexts(InteractionContextType.Guild)
    .toJSON(),

  run: async (client, interaction) => {
    await interaction.deferReply({ flags: MessageFlags.Ephemeral });
    // 指令設了 InteractionContextType.Guild，guildId 一定存在
    const guildId = interaction.guildId as string;
    try {
      const { active, items } = await eventExchangeService.listExchanges(client, {
        userId: interaction.user.id,
        guildId,
      });
      const view = buildExchangeView({
        ownerId: interaction.user.id,
        active,
        items,
      });
      await interaction.editReply(view);
    } catch (error) {
      console.log(`[ERROR] /兌換所:\n${error}\n${errStack(error)}`.red);
      await interaction.editReply("🔧 兌換所開啟失敗，請呼叫舒舒！").catch(() => {});
    }
  },
};

export = command;
