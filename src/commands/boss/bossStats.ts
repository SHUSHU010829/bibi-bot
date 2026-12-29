import {
  SlashCommandBuilder,
  PermissionFlagsBits,
  InteractionContextType,
  MessageFlags,
} from "discord.js";

import { boss } from "../../config";
import bossEngine = require("../../features/boss/bossEngine");
import bossPlayerStats = require("../../features/boss/bossPlayerStats");
import bossView = require("../../features/boss/bossView");
import type { BossSpawnSource } from "../../types/db";
import type { BibiCommand } from "../../types/command";
import { errMessage, errStack } from "../../utils/errorInfo";
import logger = require("../../utils/logger");

const SOURCES: BossSpawnSource[] = ["scheduled", "summon", "manual"];

function hpMultFor(source: BossSpawnSource) {
  if (source === "summon") return boss?.summon?.summonHpMult ?? 1;
  if (source === "scheduled") return boss?.saturdaySpawn?.hpMult ?? 1;
  return 1;
}

const command: BibiCommand = {
  subcommandOnly: true,
  devOnly: true,

  data: new SlashCommandBuilder()
    .setName("bossstats")
    .setDescription("[DEV] 魔王血量報表：下一場怎麼估、近期每場打了多少 📈")
    .setDefaultMemberPermissions(PermissionFlagsBits.Administrator)
    .setContexts(InteractionContextType.Guild)
    .addStringOption((o) =>
      o
        .setName("類型")
        .setDescription("要預估哪一種場次（預設週六固定場）")
        .addChoices(...SOURCES.map((v) => ({ name: boss?.sourceLabels?.[v] || v, value: v })))
        .setRequired(false),
    ),

  run: async (client, interaction) => {
    await interaction.deferReply({ flags: MessageFlags.Ephemeral });
    try {
      // 固定 choices（SOURCES），值一定是 BossSpawnSource
      const source = (interaction.options.getString("類型") || "scheduled") as BossSpawnSource;
      const guildId = interaction.guildId as string;
      const scaled = await bossEngine.computeScaledHp(client, guildId, hpMultFor(source), source);
      const hits = bossEngine.baseAttackLimitFor({ spawn_source: source });
      const forecast = await bossPlayerStats.forecast(client, guildId, source, hits);
      const { fights } = await bossPlayerStats.recentFights(client, guildId, null, 5);
      const killMs = await bossPlayerStats.killDurations(client, fights.map((f) => f.boss_id));
      return interaction.editReply({
        components: [
          bossView.buildBossStatsReportContainer({ guild: interaction.guild, source, scaled, forecast, fights, killMs }),
        ],
        flags: MessageFlags.IsComponentsV2,
      });
    } catch (e) {
      logger.error(`[BOSS] /bossstats 失敗：${errStack(e) || errMessage(e)}`);
      return interaction.editReply({
        components: [
          bossView.buildErrorContainer({ title: "❌ 報表產生失敗", body: "出了點狀況，請看 console。" }),
        ],
        flags: MessageFlags.IsComponentsV2,
      });
    }
  },
};

export = command;
