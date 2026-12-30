// UserCoins / CoinTransactions：金幣系統。寫入唯一入口是 features/economy/grantCoins.js。
// 此 collection 為 camelCase 命名（與 MiningProfiles 的 snake_case 不同，照 DB 原樣）。

/** 商店加成藥水的 buff 種類。寫入唯一入口是 features/shop/activeBuff.ts，
 *  值一律來自 shop.json 的商品 type，目前只有這兩種。 */
export type CoinBuffType = "xp_boost" | "coin_boost";

/** 商店金幣 / XP 加成 buff（存於 UserCoins.activeBuffs） */
export interface ActiveCoinBuff {
  type: CoinBuffType;
  multiplier: number;
  expiresAt: Date;
  source: string | null;
}

/**
 * 聊天 / 語音 / 表情金幣的緩衝區（features/economy/chatRewardBuffer.ts）：
 * 每則訊息只 inc pending，累積到門檻或每日 cron 才寫進 CoinTransactions。
 */
export interface ChatBuffer {
  pending?: Partial<Record<"message" | "voice" | "reaction", number>>;
  lastAt?: Partial<Record<"message" | "voice" | "reaction", Date>>;
  lastFlushAt?: Date;
}

export interface UserCoins {
  userId: string;
  guildId: string;
  totalCoins: number;
  /** 只累計正向獲得 */
  lifetimeCoins?: number;
  /** 只累計負向支出（存正數） */
  lifetimeSpent?: number;
  activeBuffs?: ActiveCoinBuff[];
  chatBuffer?: ChatBuffer;
  username?: string;
  avatarHash?: string | null;
  /** 反應金幣的計數器：每滿 reactionsPerCoin 給 1 金幣後歸零。 */
  reactionCounter?: number;
  createdAt?: Date;
  updatedAt?: Date;
}

/**
 * grantCoins 會依 source 動態累計 `coinsFrom_<source>` 計數欄位，
 * 所以 UserCoins 文件上還會有一組無法事先列舉的 number 欄位。
 */
export type UserCoinsDoc = UserCoins & {
  /** 只能入帳一次的發放用過的 key，見 grantCoins 的 onceKey */
  once_keys?: string[];
  [K in `coinsFrom_${string}`]?: number;
};

export interface CoinTransaction {
  userId: string;
  guildId: string;
  /** 正數 = 獲得，負數 = 支出 */
  amount: number;
  source: string;
  meta?: Record<string, unknown>;
  /** 當地時區的 ISO date（YYYY-MM-DD），每日上限聚合用 */
  date: string;
  createdAt: Date;
}

/**
 * MarketSales：市集 / 拍賣 / 交易所每筆成交的單價樣本，供反洗幣的「近期成交中位數」用。
 * item_type / item_key 是 DB 原有的 snake_case 欄位名，照 DB 原樣。
 */
export interface MarketSale {
  guildId: string;
  item_type: string;
  item_key: string;
  qty: number;
  unitPrice: number;
  totalPaid: number;
  buyerId: string;
  sellerId: string;
  listingType: string;
  settledAt: Date;
}

/**
 * PendingTransfers：待收轉帳 / 贈送邀請（features/economy/pendingTransferService.ts）。
 * 欄位為 snake_case（照 DB 原樣）。kind 把金幣與物品兩種形狀分開，
 * 呼叫端 `if (offer.kind === "coin")` 之後才讀得到 amount / fee。
 */
export type PendingTransferStatus =
  | "pending"
  | "settling"
  | "accepted"
  | "rejected"
  | "cancelled"
  | "expired"
  | "failed";

interface PendingTransferBase {
  offer_id: string;
  guild_id: string;
  sender_id: string;
  sender_name: string;
  recipient_id: string;
  recipient_name: string;
  status: PendingTransferStatus;
  channel_id: string | null;
  message_id: string | null;
  dm: boolean;
  last_reminded_at: Date | null;
  created_at: Date;
  expires_at: Date;
  settled_at: Date | null;
  updated_at?: Date;
}

export interface PendingCoinTransfer extends PendingTransferBase {
  kind: "coin";
  amount: number;
  fee: number;
  fee_rate: number;
  note: string | null;
  transfer_id: string;
}

/** item.value 是 itemRegistry 的 registry value（例："bag:ore:coal"） */
export interface PendingItemTransfer extends PendingTransferBase {
  kind: "item";
  item: { value: string; qty: number };
}

export type PendingTransfer = PendingCoinTransfer | PendingItemTransfer;
