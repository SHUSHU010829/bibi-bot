import type { Filter, WithId } from "mongodb";
import type { FoodCategory, FoodDoc } from "../../../types/db";

import {
  ContainerBuilder,
  TextDisplayBuilder,
  SeparatorBuilder,
  SeparatorSpacingSize,
  MessageFlags,
} from "discord.js";

import { CATEGORY_DISPLAY } from "../../../constants/foodCategories";
import type { ChatInputCommandInteraction, Client } from "discord.js";
import logger = require("../../../utils/logger");

export async function run(client: Client, interaction: ChatInputCommandInteraction) {
  const collection = client.collection;
  const category = interaction.options.getString("類別") as FoodCategory | null;
  const limit = interaction.options.getInteger("數量") || 10;

  await interaction.deferReply();

  try {
    const query: Filter<FoodDoc> = { drawCount: { $gt: 0 } };
    if (category) query.category = category;

    const topFoods = await collection
      .find(query)
      .sort({ drawCount: -1 })
      .limit(limit)
      .toArray();

    if (topFoods.length === 0) {
      const msg = category
        ? `目前還沒有 ${CATEGORY_DISPLAY[category]} 被抽選的記錄。\n快使用 \`/吃什麼\` 來抽選吧！`
        : "目前還沒有食物被抽選的記錄。\n快使用 `/吃什麼` 來抽選吧！";
      await interaction.editReply(msg);
      return;
    }

    const totalDraws = topFoods.reduce(
      (sum, f) => sum + (f.drawCount || 0),
      0
    );
    const medals = ["🥇", "🥈", "🥉"];

    const renderRow = (food: WithId<FoodDoc>, index: number) => {
      const rank = index + 1;
      const medal = medals[index] || `**${rank}.**`;
      const drawCount = food.drawCount || 0;
      const percentage = ((drawCount / totalDraws) * 100).toFixed(1);
      let foodDisplay =
        food.category === "beverage" && food.beverageStore
          ? `${food.beverageStore} - ${food.name}`
          : food.name;
      let categoryTag = "";
      if (!category && food.category) {
        const icon = (CATEGORY_DISPLAY[food.category] || "").split(" ")[0];
        if (icon) categoryTag = ` ${icon}`;
      }
      return `${medal} **${foodDisplay}**${categoryTag}\n　└ ${drawCount} 次（${percentage}%）`;
    };

    const top3 = topFoods.slice(0, 3).map(renderRow).join("\n\n");
    const rest = topFoods.slice(3).map(renderRow).join("\n");

    const titleText = category
      ? `# 🏆 ${CATEGORY_DISPLAY[category]} 熱門排行榜 Top ${topFoods.length}`
      : `# 🏆 食物熱門排行榜 Top ${topFoods.length}`;

    const container = new ContainerBuilder()
      .setAccentColor(0xffd700)
      .addTextDisplayComponents(new TextDisplayBuilder().setContent(titleText))
      .addSeparatorComponents(
        new SeparatorBuilder().setSpacing(SeparatorSpacingSize.Large),
      );

    if (top3) {
      container.addTextDisplayComponents(
        new TextDisplayBuilder().setContent(top3),
      );
    }

    if (rest) {
      container
        .addSeparatorComponents(new SeparatorBuilder())
        .addTextDisplayComponents(new TextDisplayBuilder().setContent(rest));
    }

    let footerText = `-# 共抽選了 **${totalDraws}** 次`;
    if (category) {
      const categoryTotal = await collection.countDocuments({ category });
      footerText += ` ・ 此分類共 **${categoryTotal}** 項食物`;
    }
    container
      .addSeparatorComponents(new SeparatorBuilder())
      .addTextDisplayComponents(new TextDisplayBuilder().setContent(footerText));

    await interaction.editReply({
      components: [container],
      flags: MessageFlags.IsComponentsV2,
    });
  } catch (error) {
    await interaction.editReply("🔧 獲取排行榜失敗，請呼叫舒舒！");
    logger.error(
      `An error occurred inside the food ranking:\n${error}`);
  }
}
