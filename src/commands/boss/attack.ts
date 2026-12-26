import {
  SlashCommandBuilder,
  InteractionContextType,
  MessageFlags,
} from "discord.js";

import { boss } from "../../config";
import bossEngine = require("../../features/boss/bossEngine");
import bossView = require("../../features/boss/bossView");
import bossAnnouncer = require("../../features/boss/bossAnnouncer");
import { settleAndAnnounce } from "../../features/boss/bossSettlement";
import bossBoard = require("../../features/boss/bossBoard");
import { displayNameOf } from "../../utils/memberRoles";
import type { BibiCommand, CommandEntryInteraction } from "../../types/command";
import { errMessage, errStack } from "../../utils/errorInfo";
import type { ChatInputCommandInteraction, Client } from "discord.js";
import logger = require("../../utils/logger");

async function runAttack(client: Client, interaction: CommandEntryInteraction, forcedCount?: number) {
  if (!boss?.enabled) {
    return interaction.editReply({
      components: [
        bossView.buildErrorContainer({
          title: "🔧 BOSS 系統未啟用",
          body: "目前還沒有 BOSS 戰可以打。",
        }),
      ],
      flags: MessageFlags.IsComponentsV2,
    });
  }

  const maxHits = boss?.maxHitsPerCommand ?? 3;
  // 看板按鈕走 forcedCount，指令才有 options
  const optionCount = "options" in interaction ? interaction.options.getInteger("次數") : null;
  const count = Math.max(1, Math.min(maxHits, forcedCount ?? optionCount ?? 1));
  const params = {
    userId: interaction.user.id,
    guildId: interaction.guildId as string,
    username: interaction.user.username,
    member: interaction.member,
  };

  if (count === 1) {
    const result = await bossEngine.applyAttack(client, params);
    if (!result.ok) {
      return interaction.editReply({
        components: [buildAttackErrorContainer(result, interaction.user.id)],
        flags: MessageFlags.IsComponentsV2,
      });
    }
    const displayName =
      displayNameOf(interaction.member, interaction.user.username);
    const container = bossView.buildAttackResultContainer({
      userId: interaction.user.id,
      displayName,
      result,
    });
    await interaction.editReply({
      components: [container],
      flags: MessageFlags.IsComponentsV2,
      allowedMentions: { parse: [] },
    });
    if (!result.killed) {
      bossBoard.scheduleRefresh(client, interaction.guildId as string, result.phaseChanged);
    }
    if (result.phaseChanged && !result.killed) {
      bossAnnouncer.announcePhase(client, result.boss, result.phaseAfter).catch(() => {});
    }
    if (result.comboTriggered) {
      bossAnnouncer.announceCombo(client, result.boss, interaction.user.id).catch(() => {});
    }
    if (result.skillBroken && !result.killed) {
      bossAnnouncer.announceSkillEvents(client, interaction.guildId as string, [result.skillBroken]).catch(() => {});
    }
    // 打爆血條 / 反攻號角是全場的事：戰鬥頻道也要看到，次數用完的人才知道可以回來。
    if (result.barEvents?.length) {
      bossAnnouncer.announceSkillEvents(client, interaction.guildId as string, result.barEvents).catch(() => {});
    }
    if (result.killed) {
      settleAndAnnounce(client, interaction.guild, result.boss.boss_id).catch((e) =>
        logger.error(`[BOSS] settle on kill failed: ${e.message}`),
      );
    }
    return;
  }

  const combo = await bossEngine.applyComboAttack(client, params, count);
  if (!combo.ok) {
    return interaction.editReply({
      components: [buildAttackErrorContainer(combo.errorResult || { reason: combo.reason }, interaction.user.id)],
      flags: MessageFlags.IsComponentsV2,
    });
  }

  const displayName =
    displayNameOf(interaction.member, interaction.user.username);
  const { container } = bossView.buildComboResultContainer({
    userId: interaction.user.id,
    displayName,
    hits: combo.hits,
    stopReason: combo.stopReason,
  });
  await interaction.editReply({
    components: [container],
    flags: MessageFlags.IsComponentsV2,
    allowedMentions: { parse: [] },
  });

  if (!combo.killed) {
    bossBoard.scheduleRefresh(client, interaction.guildId as string, combo.phaseChanged);
  }
  if (combo.phaseChanged && !combo.killed) {
    bossAnnouncer
      .announcePhase(client, combo.lastResult.boss, combo.lastResult.phaseAfter)
      .catch(() => {});
  }
  if (combo.comboTriggered) {
    bossAnnouncer.announceCombo(client, combo.lastResult.boss, interaction.user.id).catch(() => {});
  }
  if (combo.skillsBroken?.length && !combo.killed) {
    bossAnnouncer.announceSkillEvents(client, interaction.guildId as string, combo.skillsBroken).catch(() => {});
  }
  const barEvents = combo.hits.flatMap((h) => h.barEvents || []);
  if (barEvents.length) {
    bossAnnouncer.announceSkillEvents(client, interaction.guildId as string, barEvents).catch(() => {});
  }
  if (combo.killed) {
    settleAndAnnounce(client, interaction.guild, combo.lastResult.boss.boss_id).catch((e) =>
      logger.error(`[BOSS] settle on kill failed: ${e.message}`),
    );
  }
}

// 次數用完不代表出局：全場每打爆幾條血就會吹反攻號角，所有人再開一輪。
function rallyHint() {
  const r = boss?.rally || {};
  if (!r.enabled) return "看看 /boss 查戰況、為隊友加油！";
  return `全場每打爆 ${r.everyBars ?? 0} 條血會吹「反攻號角」，`
    + `所有人的出刀次數 +${r.attackBonus ?? 0}（最多 ${r.maxRallies ?? 0} 次）——先 /魔王 戰況 盯著，號角一響就回來。`;
}

// 連擊失敗時只拿得到 reason（errorResult 可能是 undefined），面板也只讀這幾個欄位
type AttackFailure = Pick<
  Extract<Awaited<ReturnType<typeof bossEngine.applyAttack>>, { ok: false }>,
  "reason" | "used" | "limit" | "ammo" | "nextRegenAt" | "max"
>;

function buildAttackErrorContainer(result: AttackFailure, userId: string) {
  if (result.reason === "disabled") {
    return bossView.buildErrorContainer({
      title: "🔧 BOSS 系統未啟用",
      body: "目前還沒有 BOSS 戰可以打。",
    });
  }
  if (result.reason === "no_active") {
    return bossView.buildErrorContainer({
      title: "🌙 沒有正在進行的 BOSS 戰",
      body: `下一場固定 BOSS 在 **週六 21:00** 出現，準備好你的武器吧！\n${bossView.summonWindowHint()}`,
      hint: "可以先 /合成 強化武器、/烹飪 製作 buff，迎接挑戰。",
    });
  }
  if (result.reason === "expired") {
    return bossView.buildErrorContainer({
      title: "⏳ BOSS 已逃離戰場",
      body: "這場 BOSS 戰已經結束，結算公告稍後就會出來！",
    });
  }
  if (result.reason === "attack_limit") {
    const container = bossView.buildErrorContainer({
      title: "⚔️ 你已用完本場攻擊次數",
      body: `每位玩家每場 BOSS 最多攻擊 **${result.limit}** 次，已用 **${result.used}** 次。`,
      hint: rallyHint(),
    });
    return bossView.addSealingAmmoOffer(container, userId, result.ammo);
  }
  if (result.reason === "no_stamina") {
    const tail = result.nextRegenAt
      ? `\n下一點體力：<t:${Math.floor(result.nextRegenAt / 1000)}:R>`
      : "";
    return bossView.buildErrorContainer({
      title: "😮‍💨 體力耗盡",
      body: `BOSS 攻擊需要體力（與地下城共用），目前 **0/${result.max}**。${tail}`,
      hint: "每小時自動回復 1 點。",
    });
  }
  return bossView.buildErrorContainer({
    title: "❌ 攻擊失敗",
    body: "出了點狀況，請稍後再試。",
  });
}

const command: BibiCommand = {
  data: new SlashCommandBuilder()
    .setName("攻擊")
    .setDescription("攻擊當前出現的 BOSS！⚔️")
    .setContexts(InteractionContextType.Guild)
    .addIntegerOption((o) =>
      o
        .setName("次數")
        .setDescription(
          `連擊幾刀（1-${boss?.maxHitsPerCommand ?? 3}，預設 1），每刀照常扣體力與出刀次數。`,
        )
        .setMinValue(1)
        .setMaxValue(boss?.maxHitsPerCommand ?? 3),
    ),

  subcommandOnly: true,

  run: async (client, interaction) => {
    await interaction.deferReply();
    try {
      return await runAttack(client, interaction);
    } catch (e) {
      logger.error(`[BOSS] /魔王 攻擊 失敗：${errStack(e) || errMessage(e)}`);
      return interaction.editReply({
        components: [
          bossView.buildErrorContainer({
            title: "❌ 攻擊失敗",
            body: "出了點狀況，請稍後再試。",
          }),
        ],
        flags: MessageFlags.IsComponentsV2,
      });
    }
  },
};

export = Object.assign(command, {
  runAttack,
  buildAttackErrorContainer,
});
