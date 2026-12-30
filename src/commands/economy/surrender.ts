import {
  SlashCommandBuilder,
  ContainerBuilder,
  TextDisplayBuilder,
  MessageFlags,
  InteractionContextType,
} from "discord.js";

import { theft } from "../../config";
import theftService = require("../../features/theft/theftService");
import { surrenderDeniedContainer, broadcast } from "../../features/theft/theftView";
import theftBoard = require("../../features/theft/theftBoard");
import { COIN_EMOJI } from "../../constants/coin";
import { displayNameOf } from "../../utils/memberRoles";
import type { SendableChannels } from "discord.js";
import type { BibiCommand } from "../../types/command";
import { errStack } from "../../utils/errorInfo";
import logger = require("../../utils/logger");

const command: BibiCommand = {
  subcommandOnly: true,
  channelBuckets: ["theft"],
  data: new SlashCommandBuilder()
    .setName("自首")
    .setDescription("向警方自首，繳保釋金解除通緝、拿回部分託管賞金 🙇")
    .setContexts(InteractionContextType.Guild),

  run: async (client, interaction) => {
    await interaction.deferReply({ flags: MessageFlags.Ephemeral });

    try {
      if (!theft?.enabled || !client.wantedListCollection) {
        return interaction.editReply("🔧 盜賊系統尚未啟動！");
      }

      const result = await theftService.surrender(client, {
        guildId: interaction.guildId as string,
        userId: interaction.user.id,
        username: displayNameOf(interaction.member, interaction.user.username),
        member: interaction.member,
      });

      if (!result.ok) {
        return interaction.editReply({
          components: [surrenderDeniedContainer(result)],
          flags: MessageFlags.IsComponentsV2,
        });
      }

      const bailLine =
        `沒收保釋金 **${result.bail.toLocaleString()}** ${COIN_EMOJI}` +
        (result.disgorge > 0 ? `（含追繳歷史贓款 ${result.disgorge.toLocaleString()}）` : "") +
        `，退回凍結賞金 **${result.bounty.toLocaleString()}** ${COIN_EMOJI}。`;
      const netLine =
        result.refunded >= 0
          ? `本次淨拿回 **${result.refunded.toLocaleString()}** ${COIN_EMOJI}，通緝已解除。`
          : `錢包再倒扣 **${Math.abs(result.refunded).toLocaleString()}** ${COIN_EMOJI}，通緝已解除。`;

      const notes: string[] = [];
      if (result.repeatCount > 0) {
        notes.push(
          `⚠️ 近期第 ${result.repeatCount + 1} 次自首，保釋比例已加重至 ${Math.round(result.forfeitPct * 100)}%`
        );
      }
      if (result.paroleUntil > Date.now()) {
        const p = Math.floor(result.paroleUntil / 1000);
        notes.push(`🚔 假釋觀察期 <t:${p}:R>（<t:${p}:t>）前不能偷竊`);
      }
      notes.push("惡名下降了一些。金盆洗手也是一條路。");

      const container = new ContainerBuilder()
        .setAccentColor(0x3498db)
        .addTextDisplayComponents(
          new TextDisplayBuilder().setContent(`# 🙇 你自首了\n${bailLine}\n${netLine}`)
        )
        .addTextDisplayComponents(
          new TextDisplayBuilder().setContent(notes.map((n) => `-# ${n}`).join("\n"))
        );

      // 公開洗白消息（自首是明面上的事）：推到通緝廣播頻道；未設定才退回當前頻道
      const washContainer = new ContainerBuilder()
        .setAccentColor(0x3498db)
        .addTextDisplayComponents(
          new TextDisplayBuilder().setContent(
            `# 🙇 通緝解除\n${interaction.user} 向警方自首，已繳交保釋金，重新做人。`
          )
        );
      const broadcasted = await broadcast(client, interaction.guildId, washContainer);
      if (!broadcasted) {
        await (interaction.channel as SendableChannels | null)
          ?.send({ components: [washContainer], flags: MessageFlags.IsComponentsV2 })
          .catch(() => {});
      }
      theftBoard.refresh(client, interaction.guildId).catch(() => {});

      return interaction.editReply({
        components: [container],
        flags: MessageFlags.IsComponentsV2,
      });
    } catch (error) {
      logger.error(`/自首:\n${error}\n${errStack(error)}`);
      await interaction.editReply("🔧 自首失敗，請呼叫舒舒！").catch(() => {});
    }
  },
};

export = command;
