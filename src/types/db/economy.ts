// UserCoins / CoinTransactions：金幣系統。寫入唯一入口是 features/economy/grantCoins.js。
// 此 collection 為 camelCase 命名（與 MiningProfiles 的 snake_case 不同，照 DB 原樣）。

/** 商店金幣 / XP 加成 buff（存於 UserCoins.activeBuffs） */
export interface ActiveCoinBuff {
  type: string;
  multiplier: number;
  expiresAt: Date;
  source: string | null;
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
  username?: string;
  avatarHash?: string | null;
  createdAt?: Date;
  updatedAt?: Date;
}

/**
 * grantCoins 會依 source 動態累計 `coinsFrom_<source>` 計數欄位，
 * 所以 UserCoins 文件上還會有一組無法事先列舉的 number 欄位。
 */
export type UserCoinsDoc = UserCoins & {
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
