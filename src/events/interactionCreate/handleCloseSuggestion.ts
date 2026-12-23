import {
PermissionFlagsBits,
  ContainerBuilder,
  TextDisplayBuilder,
  MessageFlags
} from "discord.js";
import config = require("../../config");
import { loadPanels } from "../../utils/suggestionPanelsStore";
import logger = require("../../utils/logger");
import { trackError, trackSuccess } from "../../utils/errorTracker";
import { deferReplySafe } from "../../utils/safeAck";
import { errMessage, errStack } from "../../utils/errorInfo";
import type { ButtonInteraction, Client, GuildTextBasedChannel } from "discord.js";

import { hasRole } from "../../utils/memberRoles";
async function handleCloseSuggestion(client: Client, interaction: ButtonInteraction) {
  if (!interaction.isButton()) return;
  if (interaction.customId !== "close_suggestion") return;

  try {
    if (!interaction.guild) {
      return await interaction.reply({
        content: "❌ 此功能只能在伺服器中使用。",
        flags: MessageFlags.Ephemeral,
      });
    }

    // 建議票務一定開在公會的文字頻道 / 討論串（permissionsFor、delete 都要）
    const channel = interaction.channel as GuildTextBasedChannel | null;
    if (!channel) {
      return await interaction.reply({
        content: "❌ 找不到這個頻道。",
        flags: MessageFlags.Ephemeral,
      });
    }

    if (!(await deferReplySafe(interaction, {}))) return;

    const panels = await loadPanels(client);
    let supportRoleId: string | null = null;
    for (const panel of Object.values(panels.panels || {})) {
      if (panel.guildId === interaction.guild.id && panel.supportRoleId) {
        supportRoleId = panel.supportRoleId;
        break;
      }
    }
    if (!supportRoleId) {
      supportRoleId = config.suggestion.supportRoleId;
    }

    // 討論串 / 文字頻道才有 permissionsFor，上面已確認是公會頻道
    const memberPermissions = interaction.memberPermissions;
    const hasAdminPermission =
      memberPermissions?.has(PermissionFlagsBits.Administrator) ||
      memberPermissions?.has(PermissionFlagsBits.ManageChannels) ||
      (supportRoleId && hasRole(interaction.member, supportRoleId));

    if (!hasAdminPermission) {
      const requestContainer = new ContainerBuilder()
        .setAccentColor(0xffa500)
        .addTextDisplayComponents(
          new TextDisplayBuilder().setContent(
            `# 📣 票務關閉請求\n` +
              `${interaction.user} 想要關閉此票務。\n\n請管理員確認後點擊「關閉票務」按鈕來關閉此頻道。`,
          ),
        )
        .addTextDisplayComponents(
          new TextDisplayBuilder().setContent(
            `-# <t:${Math.floor(Date.now() / 1000)}:R>`,
          ),
        );

      await interaction.editReply({
        components: [requestContainer],
        flags: MessageFlags.IsComponentsV2,
        allowedMentions: { roles: [] },
      });
      trackSuccess("close-suggestion-request");
      return;
    }

    const closeContainer = new ContainerBuilder()
      .setAccentColor(0xff0000)
      .addTextDisplayComponents(
        new TextDisplayBuilder().setContent(
          `# 🔒 票務已關閉\n此票務已被 ${interaction.user} 關閉。\n頻道將在 5 秒後刪除。`,
        ),
      )
      .addTextDisplayComponents(
        new TextDisplayBuilder().setContent(
          `-# <t:${Math.floor(Date.now() / 1000)}:R>`,
        ),
      );

    await interaction.editReply({
      components: [closeContainer],
      flags: MessageFlags.IsComponentsV2,
    });

    const t = setTimeout(async () => {
      try {
        await channel.delete();
      } catch (error) {
        logger.error(
          { source: "close-suggestion", err: errMessage(error) },
          "刪除建議票務頻道時出錯",
        );
        trackError("close-suggestion", error);
      }
    }, 5000);
    t.unref?.();
    trackSuccess("close-suggestion");
  } catch (error) {
    logger.error(
      {
        source: "close-suggestion",
        userId: interaction.user?.id,
        err: errMessage(error),
        stack: errStack(error),
      },
      "處理關閉票務按鈕時出錯",
    );
    trackError("close-suggestion", error, { userId: interaction.user?.id });

    try {
      if (interaction.deferred || interaction.replied) {
        await interaction.editReply({
          content: "❌ 處理關閉票務時發生錯誤！請聯絡管理員。",
        });
      } else {
        await interaction.reply({
          content: "❌ 處理關閉票務時發生錯誤！請聯絡管理員。",
          flags: MessageFlags.Ephemeral,
        });
      }
    } catch (replyError) {
      logger.error(
        { source: "close-suggestion", err: errMessage(replyError) },
        "回覆錯誤訊息失敗",
      );
      trackError("close-suggestion", replyError);
    }
  }
}

// 派發表用：這支 handler 認的 customId 前綴（見 handlers/interactionRouter.ts）。
// 跟上面 gate 的判斷是同一組，改 gate 一定要一起改這裡；漏了的話
// handlers/interactionRouter.coverage.test.ts 會因為「沒有人接這個 customId」而失敗。
const customIdPrefixes = ["close_suggestion"] as const;

export = Object.assign(handleCloseSuggestion, { customIdPrefixes });
