// 背包品項太多時的「選擇要賣出的…」下拉選單 → 開啟輸入數量彈窗（同 sellm_open_ 按鈕）。
// customId 格式：sellm_pick_<ownerId>_<itemType>，選項 value 為 itemKey。

import { MessageFlags } from "discord.js";
import sellCmd = require("../../commands/mining/sell");
import { SELL_PICK_PREFIX } from "../../features/shop/sellableItems";
import { errStack } from "../../utils/errorInfo";
import type { Client, StringSelectMenuInteraction } from "discord.js";

import type { SellItemType } from "../../features/shop/sellableItems";
import logger = require("../../utils/logger");
async function handleSellPickSelect(client: Client, interaction: StringSelectMenuInteraction) {
  if (!interaction.isStringSelectMenu()) return;
  const cid = interaction.customId || "";
  if (!cid.startsWith(SELL_PICK_PREFIX)) return;

  // customId 是賣出面板自己產的，itemType 必定是四種之一
  const [ownerId, itemType] = cid.slice(SELL_PICK_PREFIX.length).split("_") as [
    string,
    SellItemType,
  ];
  const itemKey = interaction.values?.[0];
  if (!ownerId || !itemType || !itemKey) return;

  if (interaction.user.id !== ownerId) {
    return interaction.reply({ content: "🚫 這不是你的背包。", flags: MessageFlags.Ephemeral });
  }

  try {
    await sellCmd.openSellQtyModal(client, interaction, {
      userId: interaction.user.id,
      guildId: interaction.guildId as string,
      itemType,
      itemKey,
    });
  } catch (err) {
    logger.error(`handleSellPickSelect:\n${err}\n${errStack(err)}`);
    if (!interaction.deferred && !interaction.replied) {
      await interaction.reply({
        content: "🔧 開啟賣出視窗失敗，請稍後再試。",
        flags: MessageFlags.Ephemeral,
      }).catch(() => {});
    }
  }
}

// 派發表用：這支 handler 認的 customId 前綴（見 handlers/interactionRouter.ts）。
// 跟上面 gate 的判斷是同一組，改 gate 一定要一起改這裡；漏了的話
// handlers/interactionRouter.coverage.test.ts 會因為「沒有人接這個 customId」而失敗。
const customIdPrefixes = [SELL_PICK_PREFIX] as const;

export = Object.assign(handleSellPickSelect, { customIdPrefixes });
