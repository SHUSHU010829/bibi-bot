import { MessageFlags } from "discord.js";

import {
  HALL_BUTTON_ID,
  buildHallContainer
} from "../../features/stock/stockKingView";
import { deferReplySafe } from "../../utils/safeAck";
import { errStack } from "../../utils/errorInfo";
import type { ButtonInteraction, Client } from "discord.js";
import logger = require("../../utils/logger");

// 公開訊息（週冠公告 / 排行榜）上的名人堂按鈕，任何人都能按，結果只回給自己。
async function handleStockKingButton(client: Client, interaction: ButtonInteraction) {
  if (!interaction.isButton?.()) return;
  if (interaction.customId !== HALL_BUTTON_ID) return;

  if (!(await deferReplySafe(interaction, { flags: MessageFlags.Ephemeral }))) return;
  try {
    if (!client.stockKingHistoryCollection) {
      return interaction.editReply("🔧 股市系統尚未就緒。");
    }
    const container = await buildHallContainer(client, {
      guildId: interaction.guildId as string,
      viewerId: interaction.user.id,
    });
    await interaction.editReply({
      components: [container],
      flags: MessageFlags.IsComponentsV2,
      allowedMentions: { parse: [] },
    });
  } catch (err) {
    logger.error(`[STOCK] 名人堂按鈕失敗:${errStack(err) || err}`);
    await interaction.editReply("❌ 查詢失敗,請稍後再試。").catch(() => {});
  }
}

// 派發表用：這支 handler 認的 customId 前綴（見 handlers/interactionRouter.ts）。
// 跟上面 gate 的判斷是同一組，改 gate 一定要一起改這裡；漏了的話
// handlers/interactionRouter.coverage.test.ts 會因為「沒有人接這個 customId」而失敗。
const customIdPrefixes = [HALL_BUTTON_ID] as const;

export = Object.assign(handleStockKingButton, { customIdPrefixes });
