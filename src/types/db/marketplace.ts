// 市集（features/marketplace/*）的 collection 文件型別。
// 欄位是拿 marketplaceService 每一處 insertOne / $set / $inc、marketplaceExpiryScheduler、
// guild_club/warehouse/guildWarehouseListingService（listing_type = guild_sell）
// 與 marketplaceView 的讀取端逐一對過寫的。欄位名為 snake_case，照 DB 原樣。

import type { ObjectId } from "mongodb";

/** 市集交易的三種物品類別；"crop" 是 itemAccess 會接住的 veggie 別名 */
export type MarketItemType = "ore" | "fish" | "veggie";

/**
 * 掛單型別：
 * - sell / barter / want / auction：單筆成交（barter 為舊的以物易物，只支援礦石）
 * - bulk：收購單（買家鎖金幣，多位賣家分批賣入）
 * - bulk_sell：賣單（賣家託管物品，多位買家分批買入）
 * - swap：物物交換（發起者託管付出物，多人分批交換）
 * - guild_sell：公會寄售（物品來自公會倉庫，收益進金庫）
 */
export type MarketListingType =
  | "sell"
  | "barter"
  | "want"
  | "auction"
  | "bulk"
  | "bulk_sell"
  | "swap"
  | "guild_sell";

/** active → settling（樂觀鎖）→ sold / cancelled / expired */
export type MarketListingStatus =
  | "active"
  | "settling"
  | "sold"
  | "cancelled"
  | "expired";

/**
 * MarketListings：所有市集掛單共用一個 collection，(guild_id, listing_id) 唯一。
 * settled_at 有 7 天 TTL（connectDb 的 market_ttl_7d，sparse）。
 *
 * 每個 listing_type 用到的欄位不同，這裡**不拆聯集**：cron 結算、我的攤位、
 * 逛攤清單都是一次掃過所有 type，拆了只會讓每個讀取端都得先 narrow。
 * 哪個 type 有哪些欄位寫在各欄位的註解裡。
 */
export interface MarketListing {
  _id?: ObjectId;
  listing_id: string;
  listing_type: MarketListingType;
  guild_id: string;
  /** 掛單發起者；bulk（收購）時其實是「買家」 */
  seller_id: string;
  seller_name?: string;
  /** 玩家自填標題（已過 sanitizeTitle），沒設為 null */
  title?: string | null;
  status: MarketListingStatus;
  created_at: Date;
  expires_at: Date;
  updated_at?: Date;
  settled_at?: Date | null;

  /** 交易物品；swap 走 give / want，guild_sell 走 item_id，舊單可能沒有這個欄位 */
  item_type?: MarketItemType | null;
  item_key?: string | null;
  /** legacy 欄位（新單仍會一起寫，供舊讀取端相容） */
  ore?: string | null;
  fish_key?: string | null;
  veggie_key?: string | null;

  /** 交易數量；bulk / bulk_sell 是總需求量，swap 是 want.qty */
  qty: number;
  /** sell / guild_sell 的一口價（總價） */
  price?: number;
  /** bulk / bulk_sell 的每件單價 */
  unit_price?: number;
  /** bulk / bulk_sell / swap 的已成交量 */
  filled_qty?: number;
  /** 掛單時長分級（bulk / bulk_sell / swap） */
  duration_days?: number;
  /** 到期前已發過一次續租邀請（marketplaceExpiryScheduler） */
  renew_offered?: boolean;

  /** barter：想換回來的礦石 */
  want_ore?: string;
  want_qty?: number;

  /** want：付款方式與內容 */
  pay_kind?: "coin" | "item";
  pay_coin?: number | null;
  pay_item_type?: MarketItemType | null;
  pay_item_key?: string | null;
  pay_qty?: number | null;
  /** legacy（want 付礦石時一併寫） */
  pay_ore?: string | null;

  /** auction：起標價 / 一口價 / 目前最高出價 */
  start_price?: number;
  buyout_price?: number | null;
  current_bid?: number | null;
  bidder_id?: string | null;
  bidder_name?: string | null;

  /** swap：付出物與想換物 */
  give?: { type: MarketItemType; key: string; qty: number };
  want?: { type: MarketItemType; key: string; qty: number };

  /** 託管內容（取消 / 到期時由 _refundEscrow 依這些欄位退回） */
  escrow_ore?: { ore: string; qty: number } | null;
  escrow_fish?: { fish_key: string; qty: number } | null;
  escrow_veggie?: { veggie_key: string; qty: number } | null;
  escrow_pay_item?: { item_type: MarketItemType; item_key: string; qty: number } | null;
  /** legacy：want 付礦石的舊託管形狀 */
  escrow_pay_ore?: { ore: string; qty: number } | null;
  escrow_coin?: number | null;
  escrow_fee?: number;
  /** guild_sell：託管在公會倉庫的數量 */
  escrow_warehouse?: { item_id: string; qty: number };

  /** 成交後回寫 */
  buyer_id?: string;
  buyer_name?: string;
  fee?: number;
  proceeds?: number;

  /** 公開掛單卡的位置，供成交 / 下架 / 到期時就地更新 */
  card_channel_id?: string;
  card_message_id?: string;

  /** guild_sell 專屬 */
  guild_club_id?: string;
  guild_club_name?: string;
  item_id?: string;
  item_kind?: string;
}

/** 退款信箱的來源標記；reason 說明為什麼進信箱 */
export type MailboxReason =
  | "overflow"
  | "expired"
  | "refund"
  | "expired_or_cancelled"
  | "bulk_fill"
  | "bulk_sell_fill"
  | "swap_fill"
  | "swap_pay"
  | "auction_won";

/**
 * MarketplaceMailbox：退還礦石時背包滿了的暫存，玩家用 /信箱 自行領取。
 * mail_id 唯一，不設 TTL（沒領就一直留著）。
 * fish / veggie 沒有容量上限，正常不會進信箱，但舊資料可能有。
 */
export interface MarketplaceMail {
  _id?: ObjectId;
  mail_id: string;
  user_id: string;
  guild_id: string;
  /** 寫入者標記（marketplace / bulk / bulk_sell / swap / barter…） */
  source?: string;
  item_type: MarketItemType;
  item_key: string;
  qty: number;
  /** 市集掛單是字串 id，交易所（barter）退款信是數字 listing_id，兩種實際都存在 */
  listing_id?: string | number | null;
  listing_type?: string | null;
  reason?: MailboxReason | string;
  created_at: Date;
  updated_at?: Date;
}
