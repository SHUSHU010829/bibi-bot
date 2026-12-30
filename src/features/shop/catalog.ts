import { shop } from "../../config";
import { isRetiredShopType } from "../town/liveRules";

/** shop.json 的商品 type。config 目前沒有 role_color_custom / custom_title / casino_token
 *  的商品條目，但購買與背包流程都還在處理它們（歷史商品仍存在玩家的 UserInventory 裡），
 *  所以這裡要把它們一併列進來。 */
export type ShopItemType =
  | "mining_cd_ticket"
  | "mining_backpack"
  | "mining_luck_potion"
  | "mining_stamina_potion"
  | "mining_stamina_potion_medium"
  | "mining_stamina_potion_large"
  | "mining_hp_potion_small"
  | "mining_hp_potion_medium"
  | "mining_hp_potion_large"
  | "mining_whetstone_inferior"
  | "fishing_rod"
  | "fishing_rare_bait"
  | "role_color"
  | "role_color_custom"
  | "custom_title"
  | "xp_boost"
  | "coin_boost"
  | "wallet_theme"
  | "card_accent"
  | "casino_token"
  | "theft_watchdog"
  | "theft_safebox"
  | "theft_cloak";

/** 商品的 payload：各 type 只用得到其中幾個鍵，全部選填。
 *  qty/uses/slots 是「每買一筆實際增加幾個」，由 OWNED_FIELD / MINING_FIELD_MAP 的
 *  payloadKey 指名要讀哪一個。 */
export interface ShopItemPayload {
  /** 每筆增加的數量（藥水 / 票券 / 防身道具） */
  qty?: number;
  /** 幸運藥水每筆增加的使用次數 */
  uses?: number;
  /** 背包擴充每筆增加的格數 */
  slots?: number;
  /** 體力 / HP 藥水每瓶回復量（≥9999 視為補滿） */
  restore?: number;
  /** 持有上限（以 qty/uses/slots 的單位計） */
  maxStack?: number;
  /** 每日購買上限（以 Asia/Taipei 跨日重置） */
  dailyLimit?: number;
  /** fishing_rod 對應 fishing.rods 的 key */
  rodId?: string;
  /** role_color 的色碼 */
  hex?: string;
  /** role_color 建立的身份組名稱 */
  roleName?: string;
  /** 加成藥水倍率 */
  multiplier?: number;
  /** 加成藥水 / 保險箱的時長 */
  durationMinutes?: number;
  /** wallet_theme 對應 shop.themes 的 key */
  themeId?: string;
  /** card_accent 的樣式 key */
  themeKey?: string;
  /** casino_token 的代幣種類 */
  token?: string;
}

/** payload 裡「每買一筆實際增加幾個」的三個數量鍵。對應欄位表的 payloadKey 只會是這幾個。 */
export type NumericPayloadKey = "qty" | "uses" | "slots";

export interface ShopItem {
  id: string;
  category: string;
  type: ShopItemType;
  name: string;
  description: string;
  price: number;
  payload?: ShopItemPayload;
  /** 有 sellPrice 才能賣回系統（見 sellableItems） */
  sellPrice?: number;
  /** 期限型商品的天數；沒有就是永久 */
  durationDays?: number;
}

export interface ShopTheme {
  name: string;
  styleId: string;
}

// JSON 推論出來是逐條的 literal union，在這裡 cast 一次，呼叫端就都拿到同一個形狀。
const ITEMS = (shop?.items ?? []) as unknown as ShopItem[];
const THEMES = (shop?.themes ?? {}) as unknown as Record<string, ShopTheme | undefined>;

// 可一次購買多筆（數量會累加）的商品型別。其餘（身份組／卡面／稱號）一次只買 1 筆。
// 加成藥水（xp_boost / coin_boost）：可一次買多瓶，時效內重買會累積天數（見 activeBuff.addBuff）。
export const STACKABLE_TYPES: ShopItemType[] = [
  "mining_luck_potion",
  "mining_cd_ticket",
  "mining_backpack",
  "mining_whetstone_inferior",
  "mining_stamina_potion",
  "mining_stamina_potion_medium",
  "mining_stamina_potion_large",
  "mining_hp_potion_small",
  "mining_hp_potion_medium",
  "mining_hp_potion_large",
  "casino_token",
  "theft_watchdog",
  "theft_cloak",
  "theft_safebox",
  "xp_boost",
  "coin_boost",
];

/** 架上的商品（下架的不列） */
export function getCatalog(): ShopItem[] {
  return allItems().filter((i) => !isRetiredShopType(i.type));
}

const allItems = (): ShopItem[] => (Array.isArray(ITEMS) ? ITEMS : []);

export function isStackable(item: ShopItem | null | undefined): boolean {
  return !!item && STACKABLE_TYPES.includes(item.type);
}

// 單次購買的數量上限：有 payload.maxStack 的商品吃持有上限，無持有上限但有每日上限者吃每日上限，其餘給一個合理的天花板。
export function stackMax(item: ShopItem | null | undefined): number {
  if (!isStackable(item)) return 1;
  const payload = item!.payload;
  if ((payload?.maxStack ?? 0) > 0) {
    return payload!.maxStack!;
  }
  if ((payload?.dailyLimit ?? 0) > 0) {
    return payload!.dailyLimit!;
  }
  return 50;
}

export function getItem(itemId: string): ShopItem | null {
  // 含下架商品：背包裡已持有的還要查得到名稱
  return allItems().find((i) => i.id === itemId) || null;
}

export function getCategories(): string[] {
  const set = new Set<string>();
  for (const item of getCatalog()) {
    if (item.category) set.add(item.category);
  }
  return Array.from(set);
}

export function getTheme(themeId: string): ShopTheme | null {
  return THEMES[themeId] || THEMES.default || null;
}
