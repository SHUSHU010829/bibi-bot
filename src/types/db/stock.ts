// 股市系統（features/stock/*）的 collection 文件型別。
// 欄位是拿 config/stocks.json、config/stockEvents.json 與 repo 裡每一處
// $set / $inc / insertOne 逐一對過寫的（marketScheduler、stockEventAdmin、
// stockWeeklyRank、httpServer/stocksApi 也會寫 / 讀這幾個 collection）。
// 命名全為 camelCase，照 DB 原樣。

import type { ObjectId } from "mongodb";

/** 市場情緒；sentimentRotation 排程每天輪換一次。 */
export type MarketSentiment = "bull" | "bear" | "sideways";

/**
 * 掛牌狀態：normal 正常、warning 下市整理期（鎖買進 / 放空）、
 * delisted 已停牌（enabled 同時為 false）。
 */
export type ListingStatus = "normal" | "warning" | "delisted";

/** StockMarket：個股本體，(guildId, symbol) 唯一。 */
export interface StockMarketDoc {
  _id?: ObjectId;
  guildId: string;
  symbol: string;
  name: string;
  currentPrice: number;
  /** 當日開盤價，同時是漲跌停的參考價 */
  openPrice?: number;
  /** 均值回歸的目標價；下市整理期會被砍到地板附近 */
  fairValue?: number;
  /** 報酬的 EMA，每個 tick 回寫 */
  momentum?: number;
  sigma?: number;
  floor?: number;
  marketSentiment?: MarketSentiment;
  enabled?: boolean;
  listingStatus?: ListingStatus;
  listedAt?: Date;
  /** 交易累積的買 / 賣壓（買為正），下一個 tick 消化 */
  pendingImpactShares?: number;
  /** 個股自訂的持股上限，未設則吃 config.maxSharesPerUser */
  maxSharesPerUser?: number;
  /** 進入 warning / delisted 的時間 */
  statusSince?: Date;
  /** 整理期內連續站上門檻的天數 */
  recoverStreak?: number;
  /** 觸發下市整理的新聞標題，洗白時 $unset */
  crashHeadline?: string;
  delistedAt?: Date;
  /** 已由候補新股補位 */
  replaced?: boolean;
  openedAt?: Date;
  sentimentUpdatedAt?: Date;
  updatedAt?: Date;
}

/** StockPrices：逐 tick 報價歷史（TTL 30 天），走勢圖的資料源。 */
export interface StockPriceDoc {
  _id?: ObjectId;
  guildId: string;
  symbol: string;
  price: number;
  timestamp: Date;
  /** tick 排程 / 突發事件 / 下市崩盤 */
  source?: "tick" | "event" | "delist_crash";
}

/** UserPortfolio：多頭持倉，(userId, guildId, symbol) 唯一。 */
export interface UserPortfolioDoc {
  _id?: ObjectId;
  userId: string;
  guildId: string;
  symbol: string;
  shares: number;
  /** 加權平均成本 */
  avgCost: number;
  username?: string;
  /** 自動停損價；null 代表沒設定（不是「沒有這個欄位」） */
  stopLoss?: number | null;
  takeProfit?: number | null;
  /** 停損 / 停利因鎖跌停賣不掉時，已私訊通知過一次 */
  limitLockNotified?: boolean;
  createdAt?: Date;
  updatedAt?: Date;
}

/** StockShorts：融券部位，(userId, guildId, symbol) 唯一。 */
export interface StockShortDoc {
  _id?: ObjectId;
  userId: string;
  guildId: string;
  symbol: string;
  shares: number;
  /** 加權平均放空價 */
  avgShort: number;
  /** 已凍結的保證金總額 */
  collateral: number;
  /** 到期預警 DM 已發過（避免每次掃描重發） */
  expiryWarned?: boolean;
  expiryWarnedAt?: Date;
  createdAt?: Date;
  updatedAt?: Date;
}

/** 交易方向；dividend 是配息派發，不是玩家下單。 */
export type StockTradeSide = "buy" | "sell" | "short_open" | "short_cover" | "dividend";

/** 強制回補的原因：斷頭 / 到期 / 下市結算。 */
export type ForcedCoverReason = "margin" | "expiry" | "delist";

/**
 * StockTransactions：成交紀錄（TTL 90 天）。
 * 欄位依 side 而異（買有 totalCost、賣有 proceeds / 稅、融券有 collateral、
 * 配息有 payout），所以全部宣告為選填而不是拆成聯集——排行榜與量能統計
 * 都是用 $group 一次掃全部 side，拆聯集只會讓那些查詢全部要 narrow 一次。
 */
export interface StockTransactionDoc {
  _id?: ObjectId;
  userId: string;
  guildId: string;
  symbol: string;
  side: StockTradeSide;
  shares: number;
  price: number;
  timestamp: Date;
  /** buy：本金 */
  totalCost?: number;
  /** sell / short_cover：成交額（融券為結算入帳額） */
  proceeds?: number;
  fee?: number;
  sellTax?: number;
  dayTradeTax?: number;
  /** sell / short_cover：已實現損益，排行榜就是加總這個欄位 */
  pnl?: number;
  avgCost?: number;
  /** short_open：凍結的保證金 */
  collateral?: number;
  avgShort?: number;
  forced?: boolean;
  reason?: ForcedCoverReason | null;
  /** dividend：實際入帳額 */
  payout?: number;
  divTax?: number;
  annualYield?: number;
  meta?: {
    /** 自動停損 / 停利成交時補寫，用來擋同一組設定重複觸發 */
    autoTrigger?: "stop_loss" | "take_profit";
    triggerPrice?: number;
  };
}

/** 事件影響的個股方向；dn（不是 down）是 config 與 DB 的原樣。 */
export type StockEventDir = "up" | "dn";

/** 突發事件定義：config 的 static 與 StockEventDefs 的 dynamic 共用這個形狀。 */
export interface StockEventDef {
  id: string;
  name: string;
  /** 股價變動比率，0.08 = +8% */
  effect: number;
  /** 個股 symbol、族群代號（config.sectors 的 key）或 "ALL" */
  stock: string;
  dir: StockEventDir;
}

/** StockEventDefs：管理員用 /股市事件 加的自訂事件，(guildId, id) 唯一。 */
export interface StockEventDefDoc extends StockEventDef {
  _id?: ObjectId;
  guildId: string;
  enabled?: boolean;
  createdAt?: Date;
  createdBy?: string;
}

/** 事件實際套用到某一檔的價格變動。 */
export interface StockEventChange {
  symbol: string;
  name: string;
  before: number;
  after: number;
}

/** StockEvents：事件觸發紀錄（TTL 見 dbMaintenance.stockEventRetentionDays）。 */
export interface StockEventDoc {
  _id?: ObjectId;
  guildId: string;
  eventId: string;
  name: string;
  effect: number;
  stock: string;
  dir: StockEventDir;
  forced?: boolean;
  /** 管理員 userId，排程觸發為 "system" */
  triggeredBy?: string;
  changes?: StockEventChange[];
  timestamp: Date;
}

/** StockBroadcast：每個 guild 進行中的播報訊息，供下一輪就地編輯。 */
export interface StockBroadcastDoc {
  _id?: ObjectId;
  guildId: string;
  channelId: string;
  messageId: string;
  updatedAt?: Date;
}

/** StockTreasury：證交所國庫（三稅的 treasuryShare 進這裡）。 */
export interface StockTreasuryDoc {
  _id?: ObjectId;
  guildId: string;
  balance: number;
  lifetimeIn: number;
  lifetimeOut: number;
  updatedAt?: Date;
}

/** StockInsiderTips：玩家買過的內線情報。 */
export interface StockInsiderTipDoc {
  _id?: ObjectId;
  userId: string;
  guildId: string;
  symbol: string;
  grade: string;
  direction: "up" | "down";
  /** 假消息（買的當下就決定，不是事後對答案） */
  isFake: boolean;
  priceAtTip: number;
  momentum: number;
  resolved: boolean;
  createdAt: Date;
  expiresAt: Date;
}

/** StockKingHistory：每週「最強操盤手」頒發紀錄，(guildId, weekStart) 唯一。 */
export interface StockKingHistoryDoc {
  _id?: ObjectId;
  guildId: string;
  titleId: string;
  userId: string;
  weekStart: Date;
  weekEnd: Date;
  pnl: number;
  trades: number;
  top: Array<{ userId: string; pnl: number; trades: number }>;
  /** 被換下來的前任（手動授予可能有多人） */
  dethroned?: string[];
  /** weekly_cron 為當週結算，backfill 為事後依成交追溯補寫 */
  source?: "weekly_cron" | "backfill";
  createdAt?: Date;
  updatedAt?: Date;
}
