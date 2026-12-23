import {
  SlashCommandBuilder,
  InteractionContextType,
} from "discord.js";

import { casino } from "../../config";
import { createTable } from "../../features/casino/poker/service";
import { displayNameOf } from "../../utils/memberRoles";
import type { BibiCommand } from "../../types/command";
import { errStack } from "../../utils/errorInfo";
import logger = require("../../utils/logger");

function getCfg() {
  return casino?.poker || {};
}

const command: BibiCommand = {
  data: new SlashCommandBuilder()
    .setName("多人德州")
    .setDescription("開一桌多人德州撲克 🃏（會自動建立執行緒，桌面在裡面跑）")
    .setContexts(InteractionContextType.Guild)
    .addSubcommand((sub) =>
      sub
        .setName("開桌")
        .setDescription("建立新牌桌並自動開執行緒")
        .addIntegerOption((opt) =>
          opt
            .setName("max_players")
            .setDescription("最多玩家人數")
            .setRequired(true)
            .setMinValue(getCfg().minPlayers ?? 2)
            .setMaxValue(getCfg().maxPlayers ?? 8)
        )
        .addIntegerOption((opt) =>
          opt
            .setName("blind")
            .setDescription("大盲注金額（小盲為一半）")
            .setRequired(true)
            .setMinValue(getCfg().minBlind ?? 10)
        )
    )
    .toJSON(),

  subcommandOnly: true,

  run: async (client, interaction) => {
    await interaction.deferReply();
    try {
      const sub = interaction.options.getSubcommand();
      if (sub !== "開桌") {
        return interaction.editReply("未知子指令。");
      }
      const maxPlayers = interaction.options.getInteger("max_players", true);
      const blind = interaction.options.getInteger("blind", true);

      if (!interaction.inCachedGuild()) {
        return interaction.editReply("🔧 開桌失敗，請呼叫舒舒！");
      }
      const result = await createTable(client, interaction, { maxPlayers, blind });
      if ("error" in result) return interaction.editReply(result.error);

      const buyIn = result.doc.buyIn.toLocaleString();
      const cfg = getCfg();
      const ttlMin = Math.round((cfg.gameTtlSeconds || 900) / 60);
      return interaction.editReply(
        `🃏 **${displayNameOf(interaction.member, interaction.user.username)}** 開了一桌德州撲克 → ${result.thread}\n` +
          `進桌費 **${buyIn}** credits ・ 大盲 **${blind}** ・ 上限 **${maxPlayers}** 人 ・ 倒數 **${ttlMin}** 分鐘\n` +
          `其他人到 ${result.thread} 點「🪑 加入」入座，開桌者按「🃏 開始」開局！`
      );
    } catch (err) {
      logger.error(`/賭場 多人德州 開桌:\n${err}\n${errStack(err)}`);
      await interaction
        .editReply("🔧 開桌失敗，請呼叫舒舒！")
        .catch(() => {});
    }
  },
};

export = command;
