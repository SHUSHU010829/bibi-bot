import { MessageFlags } from "discord.js";
import type { ChatInputCommandInteraction, Client } from "discord.js";
import logger = require("../../../utils/logger");

export async function run(client: Client, interaction: ChatInputCommandInteraction) {
  const collection = client.recommendationsCollection;
  if (!collection) {
    await interaction.reply({
      content: "🔧 推薦資料庫尚未就緒，請稍後再試。",
      flags: MessageFlags.Ephemeral,
    });
    return;
  }

  const messageId = interaction.options.getString("message_id", true);
  await interaction.deferReply({ flags: MessageFlags.Ephemeral });

  try {
    const result = await collection.findOneAndDelete({
      messageId,
      guildId: interaction.guildId as string,
    });
    const doc = result;
    if (!doc) {
      await interaction.editReply(`找不到 messageId=${messageId} 的推薦紀錄。`);
      return;
    }
    await interaction.editReply(`🗑️ 已刪除：${doc.name || "(未命名)"}`);
  } catch (error) {
    logger.error(`推薦刪除失敗：\n${error}`);
    await interaction.editReply("🔧 刪除失敗，請稍後再試。").catch(() => {});
  }
}
