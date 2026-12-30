import {
  SlashCommandBuilder,
  PermissionFlagsBits,
  InteractionContextType,
  MessageFlags,
} from "discord.js";

import { boss } from "../../config";
import bossEngine = require("../../features/boss/bossEngine");
import bossView = require("../../features/boss/bossView");
import bossBoard = require("../../features/boss/bossBoard");
import type { SendableChannels } from "discord.js";
import type { BibiCommand } from "../../types/command";
import { errMessage, errStack } from "../../utils/errorInfo";
import { guildChannelId } from "../../features/guildSettings/service";
import logger = require("../../utils/logger");

const command: BibiCommand = {
  subcommandOnly: true,
  devOnly: true,

  data: new SlashCommandBuilder()
    .setName("clearboss")
    .setDescription("[DEV] 強制中止當前 BOSS（不結算、不發獎）🧹")
    .setDefaultMemberPermissions(PermissionFlagsBits.Administrator)
    .setContexts(InteractionContextType.Guild),

  run: async (client, interaction) => {
    await interaction.deferReply({ flags: MessageFlags.Ephemeral });
    try {
      const active = await bossEngine.getActiveBoss(client, interaction.guildId as string);
      if (!active) {
        return interaction.editReply({
          components: [
            bossView.buildErrorContainer({
              title: "🌙 沒有正在進行的 BOSS",
              body: "目前沒有 active 狀態的 BOSS 可以清除。",
            }),
          ],
          flags: MessageFlags.IsComponentsV2 | MessageFlags.Ephemeral,
        });
      }

      await client.bossEventsCollection.updateOne(
        { boss_id: active.boss_id, status: "active" },
        {
          $set: {
            status: "aborted",
            settled_at: Date.now(),
            aborted_by: interaction.user.id,
          },
        },
      );
      // 清除也算魔王離場，啟動防連續出場冷卻。
      await bossEngine.markBossEnded(client, interaction.guildId as string);

      logger.info(
        `[BOSS] manual abort by ${interaction.user.id}: ${active.boss_id} hp=${active.current_hp}/${active.max_hp}`);

      await bossBoard.finalize(client, interaction.guildId as string);

      const announceId = guildChannelId(interaction.guildId, "boss");
      if (announceId) {
        const ch = await client.channels.fetch(announceId).catch(() => null);
        if (ch?.isTextBased?.()) {
          // isTextBased() 窄化後的聯集含 PartialGroupDMChannel，它沒有 send
          await (ch as SendableChannels)
            .send({
              content: `🧹 **${active.emoji} ${active.name}** 已被管理員清除，本場不發放獎勵。`,
              allowedMentions: { parse: [] },
            })
            .catch(() => {});
        }
      }

      return interaction.editReply(`✅ 已清除 ${active.emoji} **${active.name}**（HP ${(active.current_hp ?? 0).toLocaleString()}/${(active.max_hp ?? 0).toLocaleString()}）\n-# 此場不結算、不發獎`);
    } catch (e) {
      logger.error(`[BOSS] /clearboss 失敗：${errStack(e) || errMessage(e)}`);
      return interaction.editReply({
        components: [
          bossView.buildErrorContainer({
            title: "❌ 清除失敗",
            body: "出了點狀況，請看 console。",
          }),
        ],
        flags: MessageFlags.IsComponentsV2 | MessageFlags.Ephemeral,
      });
    }
  },
};

export = command;
