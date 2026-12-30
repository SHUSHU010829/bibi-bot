// /活動 請客 — 自掏腰包開一桌請全服吃
import { InteractionContextType, MessageFlags, SlashCommandBuilder } from "discord.js";
import type { BibiCommand } from "../../types/command";
import { isFeastLive } from "../../features/feast/access";
import { getOverview } from "../../features/feast/feastService";
import { buildPanel, notOpenYet } from "../../features/feast/feastView";
import { errorContainer, v2, v2Ephemeral } from "../../features/town/uiCommon";
import { errStack } from "../../utils/errorInfo";
import logger = require("../../utils/logger");

const command: BibiCommand = {
  subcommandOnly: true,
  data: new SlashCommandBuilder()
    .setName("請客")
    .setDescription("出錢開一桌請大家吃，看本週金主榜 🍲")
    .setContexts(InteractionContextType.Guild),

  run: async (client, interaction) => {
    try {
      if (!isFeastLive()) return await interaction.reply(v2Ephemeral(notOpenYet()));
      await interaction.deferReply({ flags: MessageFlags.Ephemeral });
      const { id: userId, username } = interaction.user;
      const overview = await getOverview(client, { userId, username, guildId: interaction.guildId as string });
      await interaction.editReply({ ...v2(buildPanel(userId, overview)), allowedMentions: { parse: [] } });
    } catch (error) {
      logger.error(`/活動 請客:\n${errStack(error)}`);
      const failed = errorContainer("打不開", "宴席清單讀取失敗。", "等一下再試一次。");
      await (interaction.deferred ? interaction.editReply(v2(failed)) : interaction.reply(v2Ephemeral(failed))).catch(() => {});
    }
  },
};

export = command;
