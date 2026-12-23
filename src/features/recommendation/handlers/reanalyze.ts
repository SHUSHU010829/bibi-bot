import { MessageFlags } from "discord.js";
import { analyzeRecommendation } from "../../../services/recommendationClassifier";
import { TYPE_LABEL } from "../../../constants/recommendationCategories";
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
    const doc = await collection.findOne({
      messageId,
      guildId: interaction.guildId as string,
    });
    if (!doc) {
      await interaction.editReply(`找不到 messageId=${messageId} 的推薦紀錄。`);
      return;
    }

    const analysis = await analyzeRecommendation(
      doc.content || doc.cleanText || "",
      { mapMetas: Array.isArray(doc.mapMetas) ? doc.mapMetas : [] },
    );
    await collection.updateOne(
      { messageId },
      {
        $set: {
          type: analysis.type,
          cuisine: analysis.cuisine,
          mealTimes: analysis.mealTimes,
          area: analysis.area,
          name: analysis.name,
          summary: analysis.summary,
          keywords: analysis.keywords,
          updatedAt: new Date(),
        },
      },
    );

    await interaction.editReply(
      `🔁 已重新分析：${analysis.name || "(未命名)"} → ${TYPE_LABEL[analysis.type] || analysis.type}` +
        (analysis.cuisine ? `（${analysis.cuisine}）` : "") +
        (analysis.area ? `　📍 ${analysis.area}` : ""),
    );
  } catch (error) {
    logger.error(`推薦重新分析失敗：\n${error}`);
    await interaction
      .editReply("🔧 重新分析失敗，請稍後再試。")
      .catch(() => {});
  }
}
