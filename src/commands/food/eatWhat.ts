import { SlashCommandBuilder, ActionRowBuilder, ButtonBuilder, ButtonStyle } from "discord.js";

import { commandEmojis, commandMessages } from "../../config";
import {
  CATEGORY_CHOICES,
  CATEGORY_LABEL,
} from "../../constants/foodCategories";
import autocompleteBeverageStore = require("../../utils/autocompleteBeverageStore");
import type { Filter } from "mongodb";
import type { FoodCategory, FoodDoc } from "../../types/db";
import type { BibiCommand } from "../../types/command";
import logger = require("../../utils/logger");

function pickOneName(name: string) {
  if (typeof name !== "string") return name;
  const parts = name
    .split(/[、,，;；]+/)
    .map((s) => s.trim())
    .filter((s) => s.length > 0);
  if (parts.length <= 1) return name;
  return parts[Math.floor(Math.random() * parts.length)];
}

// 清單 / 排行榜 / 飲料店（按鈕由 handleFoodMenuButton 接）
function menuRow(category: FoodCategory | null) {
  const suffix = category || "all";
  return new ActionRowBuilder<ButtonBuilder>().addComponents(
    new ButtonBuilder().setCustomId(`foodmenu_list_${suffix}`).setLabel("清單").setEmoji("📚").setStyle(ButtonStyle.Secondary),
    new ButtonBuilder().setCustomId(`foodmenu_rank_${suffix}`).setLabel("排行榜").setEmoji("🏆").setStyle(ButtonStyle.Secondary),
    new ButtonBuilder().setCustomId("foodmenu_stores").setLabel("飲料店").setEmoji("🥤").setStyle(ButtonStyle.Secondary),
  );
}

const command: BibiCommand = {
  data: new SlashCommandBuilder()
    .setName("吃什麼")
    .setDescription("食物 / 飲料選擇器！讓逼逼機器人幫你決定吃什麼、喝什麼... 🍽️🥤")
    .addStringOption((option) =>
      option
        .setName("類別")
        .setDescription("選擇類別（不選則隨機所有食物與飲料）")
        .addChoices(...CATEGORY_CHOICES)
    )
    .addStringOption((option) =>
      option
        .setName("飲料店")
        .setDescription("指定飲料店（會自動視為飲料類別）")
        .setRequired(false)
        .setAutocomplete(true)
    ),

  autocomplete: autocompleteBeverageStore,

  run: async (client, interaction) => {
    const collection = client.collection;
    // 欄位是固定 choices，值一定是 FoodDoc 的類別之一
    const category = interaction.options.getString("類別") as FoodCategory | null;
    const beverageStore = interaction.options.getString("飲料店");

    await interaction.deferReply();

    try {
      const isBeverage =
        beverageStore != null || category === "beverage";

      const query: Filter<FoodDoc> = {};
      if (isBeverage) {
        query.category = "beverage";
        if (beverageStore) {
          query.beverageStore = beverageStore;
        }
      } else if (category) {
        query.category = category;
      }

      const items = await collection.find(query).toArray();

      if (items.length === 0) {
        let msg = isBeverage
          ? "目前沒有可供選擇的飲料"
          : "目前沒有可供選擇的";
        if (beverageStore) {
          msg += `（${beverageStore}）`;
        } else if (!isBeverage && category) {
          msg += `${CATEGORY_LABEL[category]}`;
        }
        msg += "選項。";
        return interaction.editReply({ content: msg, components: [menuRow(category)] });
      }

      const picked = items[Math.floor(Math.random() * items.length)];

      await collection.updateOne(
        { _id: picked._id },
        { $inc: { drawCount: 1 } }
      );

      const pickedName = pickOneName(picked.name);

      let replyMessage = "逼逼機器人推薦你可以";

      if (picked.category === "beverage") {
        replyMessage += "喝... ";
        if (picked.beverageStore) {
          replyMessage += `**${picked.beverageStore}** 的 **${pickedName}**！ ${commandEmojis.hiiiiii}`;
        } else {
          replyMessage += `**${pickedName}**！ ${commandEmojis.hiiiiii}`;
        }
      } else {
        if (category && category !== "beverage") {
          replyMessage += `${CATEGORY_LABEL[category]}吃... `;
        } else {
          replyMessage += "吃... ";
        }
        replyMessage += `**${pickedName}**！ ${commandEmojis.hiiiiii}`;
      }

      return interaction.editReply({
        content: replyMessage,
        components: [menuRow(isBeverage ? "beverage" : category)],
      });
    } catch (error) {
      interaction.editReply(commandMessages.getFoodError);
      logger.error(
        `An error occurred inside /吃什麼:\n${error}`);
    }
  },
};

export = command;
