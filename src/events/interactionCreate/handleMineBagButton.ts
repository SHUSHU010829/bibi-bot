// 挖礦成功訊息上「🎒 查看背包」按鈕處理器。
//
// 按鈕 customId = mine_bag_<ownerId>（見 commands/mining/mine.js）。
// 以 ephemeral follow-up 顯示礦石分類的背包，不覆蓋原本的挖礦結果訊息。

import { displayNameOf } from "../../utils/memberRoles";
import { MessageFlags } from "discord.js";

// 指令模組用 `export =`，必須整包 require 回來再取用（不能直接解構）。
import mineCommand = require("../../commands/mining/mine");
const { parseMineBagId } = mineCommand;
import { buildBackpackView } from "../../features/shop/backpackView";
import { deferReplySafe } from "../../utils/safeAck";
import type { ButtonInteraction, Client } from "discord.js";
import logger = require("../../utils/logger");

async function handleMineBagButton(client: Client, interaction: ButtonInteraction) {
  if (!interaction.isButton()) return;
  const parsed = parseMineBagId(interaction.customId);
  if (!parsed) return;
  const { ownerId } = parsed;

  if (interaction.user.id !== ownerId) {
    return interaction.reply({
      content: "❌ 這不是你的背包！",
      flags: MessageFlags.Ephemeral,
    });
  }

  if (!(await deferReplySafe(interaction, { flags: MessageFlags.Ephemeral }))) return;

  try {
    const view = await buildBackpackView(client, {
      userId: interaction.user.id,
      guildId: interaction.guildId as string,
      member: interaction.member,
      displayName:
        displayNameOf(
        interaction.member,
        interaction.user.displayName || interaction.user.username,
      ),
      category: "ore",
    });
    await interaction.editReply(view);
  } catch (err) {
    logger.error(`mine_bag button:\n${err}`);
    await interaction.editReply("🔧 查詢失敗，請稍後再試。").catch(() => {});
  }
}

// 派發表用：這支 handler 認的 customId 前綴（見 handlers/interactionRouter.ts）。
// 跟上面 gate 的判斷是同一組，改 gate 一定要一起改這裡；漏了的話
// handlers/interactionRouter.coverage.test.ts 會因為「沒有人接這個 customId」而失敗。
const customIdPrefixes = [mineCommand.MINE_BAG_PREFIX] as const;

export = Object.assign(handleMineBagButton, { customIdPrefixes });
