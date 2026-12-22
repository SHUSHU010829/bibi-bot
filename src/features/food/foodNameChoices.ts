import type { Client } from "discord.js";
import type { ChatInputCommandInteraction, AutocompleteInteraction } from "discord.js";
import type { Filter } from "mongodb";
import type { FoodCategory, FoodDoc } from "../../types/db";
import { buildChoices } from "../../utils/choiceInput";

// 食物名稱的選項來源：autocomplete 清單與「刪除」的輸入解析共用同一份。
// 同名分屬不同飲料店時顯示會加上店名，但 value 一定是食物名稱本身（依名稱刪除）。
export const FOOD_NAME_STRIP = [/\([^)]*\)/g];

export async function foodNameChoices(
  client: Client,
  interaction: AutocompleteInteraction | ChatInputCommandInteraction,
) {
  const collection = client.collection;
  if (!collection) return [];

  const category = interaction.options.getString("類別") as FoodCategory | null;
  const beverageStore = interaction.options.getString("飲料店");

  const filter: Filter<FoodDoc> = {};
  if (category) filter.category = category;
  if (category === "beverage" && beverageStore) filter.beverageStore = beverageStore;

  const docs = await collection
    .find(filter, { projection: { name: 1, beverageStore: 1, category: 1 } })
    .limit(200)
    .toArray();

  const seen = new Set<string>();
  const items: { label: string; name: string }[] = [];
  for (const doc of docs) {
    if (!doc.name) continue;
    const label =
      doc.category === "beverage" && doc.beverageStore
        ? `${doc.name}（${doc.beverageStore}）`
        : doc.name;
    const key = `${label}|${doc.name}`;
    if (seen.has(key)) continue;
    seen.add(key);
    items.push({ label, name: doc.name });
  }

  return buildChoices(items, (it) => ({ name: it.label, value: it.name, search: it.name }));
}
