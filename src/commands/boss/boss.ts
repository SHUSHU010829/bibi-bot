import {
  InteractionContextType,
  MessageFlags,
  ApplicationCommandOptionType,
} from "discord.js";

import { boss } from "../../config";
import bossEngine = require("../../features/boss/bossEngine");
import bossSummon = require("../../features/boss/bossSummon");
import bossView = require("../../features/boss/bossView");
import bossItems = require("../../features/boss/bossItems");
import bossPlayerStats = require("../../features/boss/bossPlayerStats");
import { errMessage, errStack } from "../../utils/errorInfo";
import type { ChatInputCommandInteraction, Client } from "discord.js";

async function runStats(client: Client, interaction: ChatInputCommandInteraction) {
  const summary = await bossPlayerStats.playerSummary(client, interaction.guildId as string, interaction.user.id);
  return interaction.editReply({
    components: [
      bossView.buildPlayerStatsContainer({
        displayName: displayNameOf(interaction.member, interaction.user.username),
        summary,
      }),
    ],
    flags: MessageFlags.IsComponentsV2,
  });
}

async function runInfo(client: Client, interaction: CommandEntryInteraction) {
  if (!boss?.enabled) {
    return interaction.editReply({
      components: [
        bossView.buildErrorContainer({
          title: "🔧 BOSS 系統未啟用",
          body: "目前還沒有 BOSS 戰可以查看。",
        }),
      ],
      flags: MessageFlags.IsComponentsV2,
    });
  }
  const info = await bossEngine.getBossInfo(client, interaction.guildId as string);
  if (!info.ok) {
    const pending = await bossSummon.pendingSpawn(client, interaction.guildId as string);
    const sec = pending ? Math.floor(pending.spawn_at / 1000) : 0;
    return interaction.editReply({
      components: [
        bossView.buildErrorContainer({
          title: "🌙 沒有正在進行的 BOSS 戰",
          body: pending
            ? `社群召喚的魔王已經被喚醒，將於 <t:${sec}:t>（<t:${sec}:R>）現身。`
            : "下一場固定 BOSS 在 **週六 21:00** 出現。",
          hint: bossView.summonWindowHint(),
        }),
      ],
      flags: MessageFlags.IsComponentsV2,
    });
  }
  const ammo = await bossEngine.sealingAmmoState(client, {
    userId: interaction.user.id,
    guildId: interaction.guildId as string,
  });
  const items = await bossItems.inventory(client, {
    userId: interaction.user.id,
    guildId: interaction.guildId as string,
  });
  const container = bossView.buildInfoContainer({
    userId: interaction.user.id,
    displayName: displayNameOf(interaction.member, interaction.user.username),
    boss: info.boss,
    ranking: info.ranking,
    totalDamage: info.totalDamage,
    comboActive: info.comboActive,
    guild: interaction.guild,
    ammo,
    items,
  });
  return interaction.editReply({
    components: [container],
    flags: MessageFlags.IsComponentsV2,
  });
}

// 討伐道具面板：哪個道具、丟幾個由玩家在面板上決定，指令層只負責取庫存 → 呈現。
async function runItems(client: Client, interaction: CommandEntryInteraction) {
  const inv = await bossItems.inventory(client, {
    userId: interaction.user.id,
    guildId: interaction.guildId as string,
  });
  if (!inv.enabled) {
    return interaction.editReply({
      components: [bossView.buildBossItemErrorContainer("disabled")],
      flags: MessageFlags.IsComponentsV2,
    });
  }
  const boss = inv.boss;
  if (!boss) {
    return interaction.editReply({
      components: [bossView.buildBossItemErrorContainer("no_boss", { inv })],
      flags: MessageFlags.IsComponentsV2,
    });
  }
  return interaction.editReply({
    components: [
      bossView.buildBossItemsContainer({
        userId: interaction.user.id,
        displayName: displayNameOf(interaction.member, interaction.user.username),
        inv: { ...inv, boss },
      }),
    ],
    flags: MessageFlags.IsComponentsV2,
  });
}

async function runSummonProgress(client: Client, interaction: ChatInputCommandInteraction) {
  if (!boss?.enabled || !boss?.summon?.enabled) {
    return interaction.editReply({
      components: [
        bossView.buildErrorContainer({
          title: "🔧 討伐能量未啟用",
          body: "目前還沒開放靠地下城召喚魔王的功能。",
        }),
      ],
      flags: MessageFlags.IsComponentsV2,
    });
  }
  const p = await bossSummon.progress(client, interaction.guildId as string, interaction.user.id);
  return interaction.editReply({
    components: [bossView.buildSummonProgressContainer(p)],
    flags: MessageFlags.IsComponentsV2,
  });
}

import toCommandJSON = require("../../utils/commandData");
import attackCmd = require("./attack");
import { displayNameOf } from "../../utils/memberRoles";
import type { APIApplicationCommandSubcommandOption } from "discord.js";
import type { BibiCommand, CommandEntryInteraction } from "../../types/command";
import logger = require("../../utils/logger");

// 把 /攻擊 的 builder 轉成 /魔王 底下的 subcommand
function toSubcommand(mod: BibiCommand): APIApplicationCommandSubcommandOption {
  const json = toCommandJSON(mod.data);
  return {
    type: ApplicationCommandOptionType.Subcommand,
    name: json.name,
    description: json.description,
    options: (json.options || []) as APIApplicationCommandSubcommandOption["options"],
  };
}

const command: BibiCommand = {
  data: {
    name: "魔王",
    description: "BOSS 戰：攻擊與戰況 ⚔️",
    contexts: [InteractionContextType.Guild],
    options: [
      toSubcommand(attackCmd),
      {
        type: ApplicationCommandOptionType.Subcommand,
        name: "戰況",
        description: "查看當前 BOSS 戰況 📊",
        options: [],
      },
      {
        type: ApplicationCommandOptionType.Subcommand,
        name: "道具",
        description: "丟出討伐道具，直接扣魔王血量 🎒",
        options: [],
      },
      {
        type: ApplicationCommandOptionType.Subcommand,
        name: "戰績",
        description: "查看自己最近 10 場魔王戰打了多少血 📜",
        options: [],
      },
      {
        type: ApplicationCommandOptionType.Subcommand,
        name: "召喚進度",
        description: "查看討伐能量：打地下城累積，集滿自動召喚魔王 🔮",
        options: [],
      },
    ],
  },

  run: async (client, interaction) => {
    const sub = interaction.options.getSubcommand();
    if (sub === "攻擊") {
      return attackCmd.run(client, interaction);
    }

    await interaction.deferReply({ flags: MessageFlags.Ephemeral });
    try {
      if (sub === "召喚進度") {
        return await runSummonProgress(client, interaction);
      }
      if (sub === "道具") {
        return await runItems(client, interaction);
      }
      if (sub === "戰績") {
        return await runStats(client, interaction);
      }
      return await runInfo(client, interaction);
    } catch (e) {
      logger.error(`[BOSS] /魔王 戰況 失敗：${errStack(e) || errMessage(e)}`);
      return interaction.editReply({
        components: [
          bossView.buildErrorContainer({
            title: "❌ 查詢失敗",
            body: "出了點狀況，請稍後再試。",
          }),
        ],
        flags: MessageFlags.IsComponentsV2,
      });
    }
  },
};

export = Object.assign(command, {
  runInfo,
  runItems,
});
