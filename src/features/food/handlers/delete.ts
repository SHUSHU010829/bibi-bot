import type { Filter } from "mongodb";
import type { FoodCategory, FoodDoc } from "../../../types/db";
import { MessageFlags } from "discord.js";

import autocompleteBeverageStore from "../../../utils/autocompleteBeverageStore";
import autocompleteFoodName from "../../../utils/autocompleteFoodName";
import { CATEGORY_LABEL } from "../../../constants/foodCategories";
import { resolveChoice } from "../../../utils/choiceInput";
import { buildChoiceErrorContainer } from "../../../utils/choiceErrorContainer";
import { foodNameChoices, FOOD_NAME_STRIP } from "../foodNameChoices";
import type { AutocompleteInteraction, ChatInputCommandInteraction, Client } from "discord.js";
import logger = require("../../../utils/logger");

export async function autocomplete(client: Client, interaction: AutocompleteInteraction) {
  const focused = interaction.options.getFocused(true);
  if (focused.name === "飲料店") {
    return autocompleteBeverageStore(client, interaction);
  }
  if (focused.name === "食物名稱") {
    return autocompleteFoodName(client, interaction);
  }
  return interaction.respond([]).catch(() => {});
}

export async function run(client: Client, interaction: ChatInputCommandInteraction) {
  const { options } = interaction;
  const category = options.getString("類別") as FoodCategory | null;
  const beverageStore = options.getString("飲料店")?.trim() || null;

  const collection = client.collection;

  await interaction.deferReply();

  try {
    // 選單顯示「珍奶（50嵐）」但 value 只有食物名稱，玩家貼整行回來要先還原
    const picked = resolveChoice(
      options.getString("食物名稱"),
      await foodNameChoices(client, interaction),
      { strip: FOOD_NAME_STRIP },
    );
    if (!picked.ok) {
      return interaction.editReply({
        components: [buildChoiceErrorContainer(picked, { what: "食物", hint: null })],
        flags: MessageFlags.IsComponentsV2,
      });
    }
    const foodToDelete = picked.value;

    const deleteQuery: Filter<FoodDoc> = { name: foodToDelete };

    if (category) {
      deleteQuery.category = category;
    }

    if (category === "beverage" && beverageStore) {
      deleteQuery.beverageStore = beverageStore;
    }

    const matchingItems = await collection.find({ name: foodToDelete }).toArray();

    if (matchingItems.length > 1 && !category) {
      let msg = `找到多個「${foodToDelete}」選項，請指定類別：\n`;
      matchingItems.forEach((item) => {
        let itemDesc = `- ${CATEGORY_LABEL[item.category]}`;
        if (item.beverageStore) {
          itemDesc += `（${item.beverageStore}）`;
        }
        msg += itemDesc + "\n";
      });
      interaction.editReply(msg);
      return;
    }

    const deleteResult = await collection.deleteOne(deleteQuery);

    if (deleteResult.deletedCount === 1) {
      let msg = `已刪除食物選項：${foodToDelete}`;
      if (category) {
        msg += `（${CATEGORY_LABEL[category]}`;
        if (beverageStore) {
          msg += ` - ${beverageStore}`;
        }
        msg += "）";
      }
      interaction.editReply(msg);
      logger.warn(`Deleted food: ${foodToDelete}`);
    } else {
      let msg = `找不到要刪除的食物選項：${foodToDelete}`;
      if (category) {
        msg += `（${CATEGORY_LABEL[category]}`;
        if (beverageStore) {
          msg += ` - ${beverageStore}`;
        }
        msg += "）";
      }
      interaction.editReply(msg);
    }
  } catch (error) {
    interaction.editReply("🔧 刪除食物失敗，請呼叫舒舒！");
    logger.error(
      `An error occurred inside the delete food:\n${error}`);
  }
}
