import { MessageFlags } from "discord.js";
import sellCmd = require("../../commands/mining/sell");
import { parseSellTarget } from "../../features/shop/sellableItems";
import { deferUpdateSafe } from "../../utils/safeAck";
import { errStack } from "../../utils/errorInfo";
import type { ButtonInteraction, Client } from "discord.js";

import type { SellItemType } from "../../features/shop/sellableItems";
import logger = require("../../utils/logger");
async function handleSellConfirmButton(client: Client, interaction: ButtonInteraction) {
  if (!interaction.isButton()) return;
  const cid = interaction.customId || "";

  try {
    if (cid.startsWith(sellCmd.SELL_CANCEL_PREFIX)) {
      const ownerId = cid.slice(sellCmd.SELL_CANCEL_PREFIX.length);
      if (interaction.user.id !== ownerId) {
        return interaction.reply({ content: "🚫 這不是你的賣出確認。", flags: MessageFlags.Ephemeral });
      }
      return interaction.update({ components: [], content: "已取消這次賣出。" }).catch(() => {});
    }

    if (cid.startsWith(sellCmd.SELL_MODAL_OPEN_PREFIX)) {
      const target = parseSellTarget(cid.slice(sellCmd.SELL_MODAL_OPEN_PREFIX.length));
      if (!target) return;
      if (interaction.user.id !== target.ownerId) {
        return interaction.reply({ content: "🚫 這不是你的背包。", flags: MessageFlags.Ephemeral });
      }
      return await sellCmd.openSellQtyModal(client, interaction, {
        userId: interaction.user.id,
        guildId: interaction.guildId as string,
        itemType: target.itemType,
        itemKey: target.itemKey,
      });
    }

    if (cid.startsWith(sellCmd.SELL_CONFIRM_PREFIX)) {
      const rest = cid.slice(sellCmd.SELL_CONFIRM_PREFIX.length);
      const parts = rest.split("_");
      if (parts.length < 4) return;

      // customId 是賣出確認卡自己產的，itemType 必定是四種之一
      const [ownerId, itemType, qtyToken, ...keyParts] = parts as [
        string,
        SellItemType,
        string,
        ...string[],
      ];
      const itemKey = keyParts.join("_");
      const qtyArg = qtyToken === "all" ? null : Number(qtyToken);

      if (interaction.user.id !== ownerId) {
        return interaction.reply({ content: "🚫 這不是你的賣出確認。", flags: MessageFlags.Ephemeral });
      }
      if (qtyArg !== null && (!Number.isFinite(qtyArg) || qtyArg <= 0)) return;

      if (!(await deferUpdateSafe(interaction))) return;
      return await sellCmd.executeSell(client, interaction, {
        userId: interaction.user.id,
        guildId: interaction.guildId as string,
        itemType,
        itemKey,
        qtyArg,
      });
    }
  } catch (err) {
    logger.error(`handleSellConfirmButton:\n${err}\n${errStack(err)}`);
    try {
      if (interaction.deferred || interaction.replied) {
        await interaction.followUp({ content: "🔧 賣出處理失敗，請呼叫舒舒！", flags: MessageFlags.Ephemeral });
      } else {
        await interaction.reply({ content: "🔧 賣出處理失敗，請呼叫舒舒！", flags: MessageFlags.Ephemeral });
      }
    } catch (_) { /* noop */ }
  }
}

// 派發表用：這支 handler 認的 customId 前綴（見 handlers/interactionRouter.ts）。
// 跟上面 gate 的判斷是同一組，改 gate 一定要一起改這裡；漏了的話
// handlers/interactionRouter.coverage.test.ts 會因為「沒有人接這個 customId」而失敗。
const customIdPrefixes = [
  sellCmd.SELL_CANCEL_PREFIX, sellCmd.SELL_MODAL_OPEN_PREFIX, sellCmd.SELL_CONFIRM_PREFIX,
] as const;

export = Object.assign(handleSellConfirmButton, { customIdPrefixes });
