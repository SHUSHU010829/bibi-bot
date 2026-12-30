import { ContainerBuilder, MessageFlags, PermissionFlagsBits, TextDisplayBuilder } from "discord.js";
import type { ButtonInteraction, Client, Interaction, StringSelectMenuInteraction } from "discord.js";

import { developersId } from "../../config";
import { decideReport, findReport } from "../../features/support/reportService";
import { buildDecisionNotice, buildReportContainer } from "../../features/support/reportView";
import type { SupportReportDoc, SupportReportStatus } from "../../types/db";
import { errMessage, errStack } from "../../utils/errorInfo";
import logger = require("../../utils/logger");

const PREFIX = "supportReport_";
const REPLY_FLAGS = MessageFlags.IsComponentsV2 | MessageFlags.Ephemeral;

type ReportInteraction = ButtonInteraction | StringSelectMenuInteraction;

const notice = (title: string, hint: string) =>
  new ContainerBuilder()
    .setAccentColor(0xe74c3c)
    .addTextDisplayComponents(new TextDisplayBuilder().setContent(`## ❌ ${title}`))
    .addTextDisplayComponents(new TextDisplayBuilder().setContent(`-# ${hint}`));

/** 彙整可能在私訊裡，那裡沒有伺服器權限可查，只認開發者。 */
const canDecide = (interaction: ReportInteraction, report: SupportReportDoc) =>
  (developersId as string[]).includes(interaction.user.id) ||
  (interaction.guildId === report.guildId &&
    !!interaction.memberPermissions?.has(PermissionFlagsBits.Administrator));

async function notifyTickets(client: Client, report: SupportReportDoc, status: SupportReportStatus) {
  for (const { channelId } of report.tickets) {
    try {
      const channel = await client.channels.fetch(channelId);
      if (!channel?.isSendable()) continue;
      await channel.send({
        components: [buildDecisionNotice(status)],
        flags: MessageFlags.IsComponentsV2,
        allowedMentions: { parse: [] },
      });
    } catch (err) {
      // 票務關閉後頻道就刪了，通知不到是正常的
      logger.debug(`[Support] 票務 ${channelId} 通知失敗：${errMessage(err)}`);
    }
  }
}

async function handleSupportReport(client: Client, interaction: Interaction) {
  if (!interaction.isButton() && !interaction.isStringSelectMenu()) return;
  if (!interaction.customId.startsWith(PREFIX)) return;

  try {
    const picking = interaction.isStringSelectMenu();
    const [, status, id] = picking
      ? ["", "", interaction.values[0]]
      : interaction.customId.split("_");
    if (picking) await interaction.deferReply({ flags: MessageFlags.Ephemeral });
    else await interaction.deferUpdate();

    const report = await findReport(client, id);
    if (!report || !canDecide(interaction, report)) {
      const container = report
        ? notice("只有管理員能處理回報", "需要這個伺服器的管理員權限")
        : notice("找不到這筆回報", "結案一段時間後會自動清除，請看最新的彙整");
      await interaction.followUp({ components: [container], flags: REPLY_FLAGS });
      return;
    }
    if (picking) {
      await interaction.editReply({ components: [buildReportContainer(report)], flags: MessageFlags.IsComponentsV2 });
      return;
    }

    const decided = await decideReport(client, report, status as SupportReportStatus, interaction.user.id);
    const latest = (await findReport(client, id)) ?? report;
    await interaction.editReply({ components: [buildReportContainer(latest)], flags: MessageFlags.IsComponentsV2 });
    if (decided) {
      await notifyTickets(client, latest, latest.status);
    } else {
      await interaction.followUp({
        components: [notice("這筆回報已經有人處理過了", "上方已更新成目前的狀態")],
        flags: REPLY_FLAGS,
      });
    }
  } catch (error) {
    logger.error(`處理票務回報失敗：\n${error}\n${errStack(error)}`);
    if (interaction.deferred || interaction.replied) {
      await interaction
        .followUp({ components: [notice("處理失敗", "請稍後再按一次")], flags: REPLY_FLAGS })
        .catch(() => {});
    }
  }
}

const customIdPrefixes = [PREFIX] as const;

export = Object.assign(handleSupportReport, { customIdPrefixes });
