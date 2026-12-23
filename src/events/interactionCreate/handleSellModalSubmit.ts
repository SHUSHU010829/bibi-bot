import { MessageFlags } from "discord.js";
import sellCmd = require("../../commands/mining/sell");
import { SELL_MODAL_QTY_PREFIX, parseSellTarget } from "../../features/shop/sellableItems";
import { errStack } from "../../utils/errorInfo";
import type { Client, ModalSubmitInteraction } from "discord.js";
import logger = require("../../utils/logger");

async function handleSellModalSubmit(client: Client, interaction: ModalSubmitInteraction) {
  if (!interaction.isModalSubmit()) return;
  const cid = interaction.customId || "";
  if (!cid.startsWith(SELL_MODAL_QTY_PREFIX)) return;

  try {
    const target = parseSellTarget(cid.slice(SELL_MODAL_QTY_PREFIX.length));
    if (!target) return;
    if (interaction.user.id !== target.ownerId) {
      return interaction.reply({ content: "🚫 這不是你的背包。", flags: MessageFlags.Ephemeral });
    }
    return await sellCmd.handleSellModalSubmit(client, interaction, {
      userId: interaction.user.id,
      guildId: interaction.guildId as string,
      itemType: target.itemType,
      itemKey: target.itemKey,
    });
  } catch (err) {
    logger.error(`handleSellModalSubmit:\n${err}\n${errStack(err)}`);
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
const customIdPrefixes = [SELL_MODAL_QTY_PREFIX] as const;

export = Object.assign(handleSellModalSubmit, { customIdPrefixes });
