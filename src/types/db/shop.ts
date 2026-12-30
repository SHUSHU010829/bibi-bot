// 商店三個 collection 的 document 型別。
//
// 欄位名照 DB 原樣（camelCase），$set 的 key 必須字面對應。

import type { ShopItemPayload, ShopItemType } from "../../features/shop/catalog";

/**
 * UserInventory。同人同 guild 同 itemId 可有多筆（到期時間 / 裝備狀態不同）。
 *
 * 兩種形狀共用一個 collection：
 * - 一般道具（role_color / wallet_theme / card_accent / custom_title）：
 *   payload + equipped + expiresAt，一次購買一筆。
 * - casino_token：以 (userId, guildId, itemId, type, token) 為鍵 upsert，數量累加在 qty，
 *   沒有 payload / equipped / expiresAt。
 * 兩種的欄位差異不拆聯集：背包與過期清理都是一次掃全部 type，拆了只會讓每個讀取點先 narrow。
 */
export interface UserInventoryDoc {
  userId: string;
  guildId: string;
  itemId: string;
  name: string;
  type: ShopItemType;
  payload?: ShopItemPayload;
  /** 同 type 只能裝備一件（role_color 與 role_color_custom 視為同群，見 equipItem） */
  equipped?: boolean;
  /** null = 永久 */
  expiresAt?: Date | null;
  /** shopExpiryScheduler 掃到期後標記，之後不再視為持有 */
  expired?: boolean;
  acquiredAt?: Date;
  updatedAt?: Date;
  /** casino_token 專用：代幣種類與持有數 */
  token?: string;
  qty?: number;
  /** 贊助發放的道具（grantDonationPerks）會帶這兩個欄位 */
  source?: string;
  freeGrant?: boolean;
  /** 邀請限定顏色：已經算過天數的朋友 */
  grants?: string[];
}

/** ShopTransactions。TTL 180 天，只當購買紀錄與「今日已購」的來源用。 */
export interface ShopTransactionDoc {
  userId: string;
  guildId: string;
  itemId: string;
  name: string;
  type: ShopItemType;
  /** 可堆疊商品的筆數；每日上限與持有上限都以此累加 */
  quantity: number;
  unitPrice: number;
  price: number;
  balanceAfter: number;
  createdAt: Date;
}

/** ShopRoleCache。每 guild 每色一筆（unique index），避免同色重複建身份組。 */
export interface ShopRoleCacheDoc {
  guildId: string;
  hex: string;
  roleId: string;
  roleName: string;
  createdAt?: Date;
  updatedAt?: Date;
}
