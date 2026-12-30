import {
  SlashCommandBuilder,
  MessageFlags,
  InteractionContextType,
} from "discord.js";
import pendingTransferService = require("../../features/economy/pendingTransferService");
import { buildStatusContainer } from "../../features/economy/pendingTransferView";
import type { BibiCommand } from "../../types/command";
import { errStack } from "../../utils/errorInfo";
import logger = require("../../utils/logger");

const command: BibiCommand = {
  subcommandOnly: true,
  channelBuckets: ["general", "marketplace", "mining"],

  data: new SlashCommandBuilder()
    .setName("待收")
    .setDescription("查看你送出（對方收了沒）與要收的待收轉帳 / 贈送 📮")
    .setContexts(InteractionContextType.Guild)
    .toJSON(),

  run: async (client, interaction) => {
    await interaction.deferReply({ flags: MessageFlags.Ephemeral });
    try {
      const { incoming, outgoing } = await pendingTransferService.listForUser(
        client,
        interaction.guildId as string,
        interaction.user.id
      );

      if (incoming.length === 0 && outgoing.length === 0) {
        return interaction.editReply("📭 你目前沒有待收，也沒有送出中的轉帳 / 贈送。");
      }

      return interaction.editReply({
        components: [buildStatusContainer({ incoming, outgoing })],
        flags: MessageFlags.IsComponentsV2,
        allowedMentions: { users: [] },
      });
    } catch (error) {
      logger.error(`/待收:\n${error}\n${errStack(error)}`);
      await interaction.editReply("🔧 查詢失敗，請呼叫舒舒！").catch(() => {});
    }
  },
};

export = command;
