import type { ObjectId } from "mongodb";

/** foodCategories.CATEGORIES 的鍵。 */
export type FoodCategory = "breakfast" | "lunch" | "dinner" | "snack" | "beverage";

/**
 * FoodList（/吃什麼 的候選清單）：唯一鍵是 (name, category, beverageStore)。
 * beverageStore 只有 category === "beverage" 才會寫，用來區分同名飲料。
 */
export interface FoodDoc {
  _id?: ObjectId;
  name: string;
  category: FoodCategory;
  /** 被抽中的次數，排行榜用。 */
  drawCount: number;
  beverageStore?: string | null;
}
