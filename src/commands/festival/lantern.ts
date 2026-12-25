import { InteractionContextType, MessageFlags, SlashCommandBuilder } from "discord.js";
import { festival } from "../../config";
import { panel } from "../../features/festival/lanternView";
import { errorContainer, v2 } from "../../features/festival/ui";
import type { BibiCommand } from "../../types/command";
import { errStack } from "../../utils/errorInfo";
import logger = require("../../utils/logger");

const command: BibiCommand = {
  data: new SlashCommandBuilder()
    .setName("燈謎")
    .setDescription("燈謎大會：出題考大家，或猜別人的燈謎 🏮")
    .setContexts(InteractionContextType.Guild),
  ephemeral: true,

  run: async (client, interaction) => {
    await interaction.deferReply({ flags: MessageFlags.Ephemeral });
    try {
      const container = festival.enabled
        ? await panel(client, interaction.guildId as string, interaction.user.id)
        : errorContainer("活動沒有開放", "節日活動目前關閉。", "開放時會另外公告。");
      await interaction.editReply(v2(container));
    } catch (e) {
      logger.error(`/燈謎：\n${errStack(e) || e}`);
      await interaction
        .editReply(v2(errorContainer("出了點問題", "面板打不開。", "稍等一下再試，還是不行請告訴舒舒。")))
        .catch(() => {});
    }
  },
};

export = command;
