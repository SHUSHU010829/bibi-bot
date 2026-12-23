// 處理「背包滿，繼續操作會把溢出折金幣」的二次確認按鈕。
//
// 路由 prefix：
//   mine_overflow_confirm_<userId>      → 重跑挖礦，allowOverflow=true
//   mine_overflow_cancel_<userId>       → 取消
//
// 賭石（appraise_overflow_*）與地下城（dungeon_overflow_*）由各自既有 handler 處理。
// 贈送改為「待收 / 可拒收」流程，溢出在收下時自動折金幣，不再走這裡的二次確認。

import {
  MessageFlags,
  ContainerBuilder,
  TextDisplayBuilder
} from "discord.js";
import mineCmd = require("../../commands/mining/mine");
import { deferUpdateSafe } from "../../utils/safeAck";
import { errStack } from "../../utils/errorInfo";
import type { ButtonInteraction, Client } from "discord.js";
import logger = require("../../utils/logger");

async function replyEphemeral(interaction: ButtonInteraction, content: string) {
  try {
    if (interaction.deferred || interaction.replied) {
      await interaction.followUp({ content, flags: MessageFlags.Ephemeral });
    } else {
      await interaction.reply({ content, flags: MessageFlags.Ephemeral });
    }
  } catch (_) {
    /* noop */
  }
}

function cancelledPanel(text: string) {
  return new ContainerBuilder()
    .setAccentColor(0x95a5a6)
    .addTextDisplayComponents(new TextDisplayBuilder().setContent(text));
}

async function handleOverflowConfirm(client: Client, interaction: ButtonInteraction) {
  if (!interaction.isButton()) return;
  const cid = interaction.customId || "";

  try {
    // ─── 挖礦溢出確認 ─────────────────────────────────────────────────────────
    if (cid.startsWith(mineCmd.MINE_OVERFLOW_CONFIRM_PREFIX)) {
      const ownerId = cid.slice(mineCmd.MINE_OVERFLOW_CONFIRM_PREFIX.length);
      if (interaction.user.id !== ownerId) {
        return replyEphemeral(interaction, "🚫 這不是你的挖礦。");
      }
      if (!(await deferUpdateSafe(interaction))) return;
      return await mineCmd.executeMine(client, interaction, { allowOverflow: true });
    }
    if (cid.startsWith(mineCmd.MINE_OVERFLOW_CANCEL_PREFIX)) {
      const ownerId = cid.slice(mineCmd.MINE_OVERFLOW_CANCEL_PREFIX.length);
      if (interaction.user.id !== ownerId) {
        return replyEphemeral(interaction, "🚫 這不是你的挖礦。");
      }
      return interaction
        .update({
          components: [cancelledPanel("✖️ 已取消這次挖礦。")],
          flags: MessageFlags.IsComponentsV2,
        })
        .catch(() => {});
    }
  } catch (err) {
    logger.error(`handleOverflowConfirm:\n${err}\n${errStack(err)}`);
    await replyEphemeral(interaction, "🔧 處理失敗，請呼叫舒舒！");
  }
}

// 派發表用：這支 handler 認的 customId 前綴（見 handlers/interactionRouter.ts）。
// 跟上面 gate 的判斷是同一組，改 gate 一定要一起改這裡；漏了的話
// handlers/interactionRouter.coverage.test.ts 會因為「沒有人接這個 customId」而失敗。
const customIdPrefixes = [
  mineCmd.MINE_OVERFLOW_CONFIRM_PREFIX, mineCmd.MINE_OVERFLOW_CANCEL_PREFIX,
] as const;

export = Object.assign(handleOverflowConfirm, { customIdPrefixes });
