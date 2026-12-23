import { getItem } from "./catalog";
import type { MiningProfileDoc } from "../../types/db";

// 從 /背包 的「賣出」按鈕開啟「輸入數量」彈窗：sellm_open_<ownerId>_<itemType>_<itemKey>
// 彈窗送出後的 customId：sellm_qty_<ownerId>_<itemType>_<itemKey>
// itemType 為 ore/fish/veggie/item（無底線），itemKey 可含底線 → 用 split 後首二段解析。
export const SELL_MODAL_OPEN_PREFIX = "sellm_open_";
export const SELL_MODAL_QTY_PREFIX = "sellm_qty_";
// 品項太多改用下拉選單：sellm_pick_<ownerId>_<itemType>，選項 value 為 itemKey。
export const SELL_PICK_PREFIX = "sellm_pick_";

/** /賣出 與背包賣出按鈕共用的物品類別 */
export type SellItemType = "ore" | "fish" | "veggie" | "item";

export interface SellTarget {
  ownerId: string;
  itemType: SellItemType;
  itemKey: string;
}

export function parseSellTarget(rest: string | null | undefined): SellTarget | null {
  if (!rest) return null;
  const parts = rest.split("_");
  if (parts.length < 3) return null;
  const [ownerId, itemType, ...keyParts] = parts;
  const itemKey = keyParts.join("_");
  if (!ownerId || !itemType || !itemKey) return null;
  // 類別字串不在這裡驗；不認得的類別由 previewSell 回「未知物品類型」的錯誤卡片
  return { ownerId, itemType: itemType as SellItemType, itemKey };
}

/** 持有量欄位一定是數字計數欄位；限制在這個集合，新增道具時填錯欄位會當場被擋下 */
export type ProfileCountField = {
  [K in keyof MiningProfileDoc]-?: NonNullable<MiningProfileDoc[K]> extends number ? K : never;
}[keyof MiningProfileDoc];

interface SellableMeta {
  /** 持有量所在的 MiningProfiles 欄位 */
  field: ProfileCountField;
  emoji: string;
  unit: string;
}

// 可賣回系統的商店道具：itemKey → 持有量所在的 profile 欄位、顯示用 emoji / 單位。
// 名稱與賣價（sellPrice）一律讀 shop.json 該商品定義，這裡只補「存哪個欄位 / 怎麼顯示」。
// 要再開放其他道具可賣，shop.json 補 sellPrice，再來這裡加一條對應欄位即可。
export const SELLABLE: Record<string, SellableMeta | undefined> = {
  mining_whetstone_inferior: { field: "whetstone_inferior_count", emoji: "🪨", unit: "個" },
};

export interface SellableItem {
  key: string;
  name: string;
  emoji: string;
  unit: string;
  field: ProfileCountField;
  sellPrice: number;
}

export function getSellableItem(itemKey: string): SellableItem | null {
  const meta = SELLABLE[itemKey];
  if (!meta) return null;
  const def = getItem(itemKey);
  if (!def || typeof def.sellPrice !== "number" || def.sellPrice <= 0) return null;
  return {
    key: itemKey,
    name: def.name,
    emoji: meta.emoji,
    unit: meta.unit,
    field: meta.field,
    sellPrice: def.sellPrice,
  };
}

export function sellableChoices(): { name: string; value: string }[] {
  return Object.keys(SELLABLE)
    .map(getSellableItem)
    .filter((s): s is SellableItem => s !== null)
    .map((s) => ({ name: `${s.name}（道具）`, value: `item:${s.key}` }));
}
