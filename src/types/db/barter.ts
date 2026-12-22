// 交易所（features/barter/*）的 collection 文件型別。
// 欄位是拿 barterService 的 insertOne / 每一處 $set 與 barterView 的讀取端逐一對過寫的。

/** 可掛單的三種物品類別，對應 miningProfile 的 backpack / veggie_bag / fish_bag */
export type BarterItemType = "ore" | "crop" | "fish";

/** active → settling（樂觀鎖）→ sold；或 cancelled / expired，兩者都會退還託管物品 */
export type BarterListingStatus =
  | "active"
  | "settling"
  | "sold"
  | "cancelled"
  | "expired";

/** 掛單裡「給出 / 想要」兩邊共用的物品描述 */
export interface BarterItemRef {
  type: BarterItemType;
  key: string;
  qty: number;
}

/**
 * BarterListings：(guild_id, listing_id) 唯一，listing_id 由 genListingId 以 guild 為單位遞增。
 * 上架時就把 offer 從賣方背包扣走託管，所以 cancelled / expired 一定要退還（_refundOffer）。
 */
export interface BarterListing {
  listing_id: number;
  guild_id: string;
  seller_id: string;
  seller_name: string;
  /** 玩家自填標題，sanitizeTitle 後為空則存 null */
  title: string | null;
  offer: BarterItemRef;
  want: BarterItemRef;
  /** 上架當下算出的手續費，僅供顯示；實際成交時以成交當下的 computeFee 為準 */
  fee_at_creation: number;
  status: BarterListingStatus;
  created_at: Date;
  expires_at: Date;
  updated_at: Date;
  /** sold / cancelled / expired 時寫入 */
  settled_at: Date | null;
  /** 以下三個只有 status = sold 才有 */
  buyer_id?: string;
  buyer_name?: string;
  fee?: number;
}
