import {
  SlashCommandBuilder,
  MessageFlags,
  InteractionContextType,
} from "discord.js";

import { buildStatusView } from "../../features/buff/buffView";
import { appendNav } from "../../features/playerStatus/statusNav";
import { displayNameOf } from "../../utils/memberRoles";
import type { BibiCommand } from "../../types/command";
import { errStack } from "../../utils/errorInfo";
import logger = require("../../utils/logger");

const command: BibiCommand = {
  ephemeral: true,
  data: new SlashCommandBuilder()
    .setName("狀態")
    .setDescription("查看體力、所有加成與生效中 Buff（身分組／食物／公會／活動）✨")
    .setContexts(InteractionContextType.Guild),

  run: async (client, interaction) => {
    await interaction.deferReply({ flags: MessageFlags.Ephemeral });

    try {
      const view = await buildStatusView(client, {
        userId: interaction.user.id,
        guildId: interaction.guildId as string,
        member: interaction.member,
        displayName:
          displayNameOf(interaction.member, interaction.user.username),
      });
      appendNav(view, interaction.user.id, "buff");
      await interaction.editReply(view);
    } catch (error) {
      logger.error(`/狀態:\n${error}\n${errStack(error)}`);
      await interaction.editReply("🔧 查詢狀態失敗，請呼叫舒舒！").catch(() => {});
    }
  },
};

export = command;
