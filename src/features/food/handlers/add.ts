import { MessageFlags } from "discord.js";
import type { Filter } from "mongodb";
import type { FoodCategory, FoodDoc } from "../../../types/db";
import autocompleteBeverageStore from "../../../utils/autocompleteBeverageStore";
import { CATEGORY_LABEL } from "../../../constants/foodCategories";
import { errCode } from "../../../utils/errorInfo";
import type { ChatInputCommandInteraction, Client } from "discord.js";
import logger = require("../../../utils/logger");

export async function run(client: Client, interaction: ChatInputCommandInteraction) {
  const { options } = interaction;
  const newFood = options.getString("食物名稱")?.trim();
  const category = options.getString("類別", true) as FoodCategory;
  const beverageStore = options.getString("飲料店")?.trim() || null;

  const collection = client.collection;

  if (!newFood) {
    await interaction.reply({
      content: "❌ 食物名稱不能為空白！",
      flags: MessageFlags.Ephemeral,
    });
    return;
  }

  await interaction.deferReply();

  try {
    const foodData: FoodDoc = {
      name: newFood,
      category: category,
      drawCount: 0,
    };

    if (category === "beverage" && beverageStore) {
      foodData.beverageStore = beverageStore;
    }

    const checkQuery: Filter<FoodDoc> = { name: newFood, category };
    if (category === "beverage" && beverageStore) {
      checkQuery.beverageStore = beverageStore;
    }

    const existingFood = await collection.findOne(checkQuery);
    if (existingFood) {
      let msg = `這項已經在${CATEGORY_LABEL[category]}清單內了：${newFood}`;
      if (beverageStore) {
        msg += `（${beverageStore}）`;
      }
      interaction.editReply(msg);
    } else {
      await collection.insertOne(foodData);
      let msg = `已新增${CATEGORY_LABEL[category]}選項：${newFood}`;
      if (beverageStore) {
        msg += `（${beverageStore}）`;
      }
      interaction.editReply(msg);
    }
  } catch (error) {
    if (errCode(error) === 11000) {
      let msg = `這項已經在${CATEGORY_LABEL[category]}清單內了：${newFood}`;
      if (beverageStore) {
        msg += `（${beverageStore}）`;
      }
      interaction.editReply(msg);
      return;
    }
    interaction.editReply("新增食物失敗，是不是太難吃了 :(");
    logger.error(
      `An error occurred inside the increase food:\n${error}`);
  }
}

export { autocompleteBeverageStore as autocomplete };
