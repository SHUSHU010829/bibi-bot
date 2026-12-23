import type { Filter } from "mongodb";
import type { FoodCategory, FoodDoc } from "../../../types/db";

import autocompleteBeverageStore from "../../../utils/autocompleteBeverageStore";
import { CATEGORY_LABEL } from "../../../constants/foodCategories";
import type { ChatInputCommandInteraction, Client } from "discord.js";
import logger = require("../../../utils/logger");

export async function run(client: Client, interaction: ChatInputCommandInteraction) {
  const { options } = interaction;
  const foodListStr = options.getString("食物清單") || "";
  const category = options.getString("類別", true) as FoodCategory;
  const beverageStore = options.getString("飲料店")?.trim() || null;

  const collection = client.collection;

  await interaction.deferReply();

  try {
    const foodNames = [
      ...new Set<string>(
        foodListStr
          .split(/[,，、;；]+/)
          .map((name) => name.trim())
          .filter((name) => name.length > 0)
      ),
    ];

    if (foodNames.length === 0) {
      interaction.editReply("❌ 沒有有效的食物名稱！");
      return;
    }

    const existingQuery: Filter<FoodDoc> = { name: { $in: foodNames }, category };
    if (category === "beverage" && beverageStore) {
      existingQuery.beverageStore = beverageStore;
    }
    const existingDocs = await collection
      .find(existingQuery, { projection: { name: 1 } })
      .toArray();
    const existingNames = new Set(existingDocs.map((doc) => doc.name));

    const skippedItems = [...existingNames];
    const toInsert = foodNames
      .filter((name) => !existingNames.has(name))
      .map((name) => {
        const doc: FoodDoc = { name, category, drawCount: 0 };
        if (category === "beverage" && beverageStore) {
          doc.beverageStore = beverageStore;
        }
        return doc;
      });

    let addedCount = 0;
    if (toInsert.length > 0) {
      try {
        const result = await collection.insertMany(toInsert, {
          ordered: false,
        });
        addedCount = result.insertedCount ?? toInsert.length;
      } catch (insertError) {
        // ordered: false 的 insertMany 失敗時丟的是 MongoBulkWriteError，
        // 成功的筆數在 result、每一筆的失敗原因在 writeErrors。
        const bulkError = insertError as {
          result?: { insertedCount?: number };
          writeErrors?: { err?: { op?: { name?: string } } }[];
        };
        addedCount = bulkError.result?.insertedCount ?? 0;
        const failedNames = (bulkError.writeErrors || [])
          .map((e) => e.err?.op?.name)
          .filter((name): name is string => Boolean(name));
        skippedItems.push(...failedNames);
      }
    }
    const skippedCount = skippedItems.length;

    let replyMsg = `✅ 批次新增完成！\n\n`;
    replyMsg += `**${CATEGORY_LABEL[category]}**`;
    if (beverageStore) {
      replyMsg += `（${beverageStore}）`;
    }
    replyMsg += `\n\n`;
    replyMsg += `✅ 成功新增：${addedCount} 項\n`;
    replyMsg += `⏭️ 已存在跳過：${skippedCount} 項\n`;

    if (skippedItems.length > 0 && skippedItems.length <= 10) {
      replyMsg += `\n跳過的項目：${skippedItems.join(", ")}`;
    }

    interaction.editReply(replyMsg);
  } catch (error) {
    interaction.editReply("批次新增食物失敗，請檢查格式是否正確 :(");
    logger.error(
      `An error occurred inside the batch add food:\n${error}`);
  }
}

export { autocompleteBeverageStore as autocomplete };
