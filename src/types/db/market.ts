// 每日行情（features/oreMarket/orePriceEngine）的文件型別。
// 礦石 / 魚 / 作物三種行情共用同一份 document，date 是 unique index。

/** 物品 key → 當日價格或浮動係數 */
export type PriceMap = Record<string, number>;

/**
 * OreMarketPrices：一天一筆，date 為 yyyyMMdd（台北日界）。
 * 礦石價用 $setOnInsert 凍結，魚 / 作物用 $set 後補，所以後兩組可能還沒寫入。
 */
export interface OreMarketPriceDoc {
  date: string;
  prices?: PriceMap;
  factors?: PriceMap;
  fishPrices?: PriceMap;
  fishFactors?: PriceMap;
  cropPrices?: PriceMap;
  cropFactors?: PriceMap;
  createdAt?: Date;
}
