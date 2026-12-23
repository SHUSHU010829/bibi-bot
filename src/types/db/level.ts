// UserLevels：等級、XP、簽到、徽章、稱號、卡面主題。寫入主入口是 features/leveling/grantXp.js。

/** gameTitles（權威解鎖清單）平行存放的詮釋資料，寫入入口是
 *  features/gameTitles/gameTitleService 的 writeTitleMeta()。
 *  grantedAt / expiresAt / revokedAt 都存成 epoch 毫秒，不是 Date。 */
export interface GameTitleMeta {
  titleId: string;
  grantedAt?: number;
  expiresAt?: number | null;
  source?: string;
  status?: "active" | "revoked" | "expired";
  revokedAt?: number;
}

export interface UserLevels {
  userId: string;
  guildId: string;
  totalXp: number;
  level?: number;
  username?: string;
  avatarHash?: string | null;

  // 簽到
  /** 最後一次簽到的當地日期（YYYY-MM-DD），不是 Date */
  lastDailyAt?: string | null;
  /** 當次簽到有沒有押倍（押倍後隔天沒簽就一律歸零，不能用補簽卡） */
  lastDailyPledge?: boolean;
  streak?: number;
  streakFreezes?: number;
  longestStreak?: number;
  totalCheckins?: number;

  // 活動量計數
  totalMessages?: number;
  totalVoiceMinutes?: number;
  totalReactionsReceived?: number;

  // 外觀 / 稱號
  badges?: string[];
  displayBadges?: string[];
  title?: string | null;
  cardAccent?: string;
  walletTheme?: string;
  // 清除時寫入 null（見 features/donation/customCardNumber.ts）
  customCardNumber?: string | null;
  gameTitles?: string[];
  gameTitleMeta?: GameTitleMeta[];
  /** 舊 AuctionListings 遷移過來的成交基數，只在拍賣商人稱號的進度上相加。 */
  legacy_auction_sold_count?: number;

  createdAt?: Date;
  updatedAt?: Date;
}

/** grantXp 會依 source 動態累計 `xpFrom_<source>` 計數欄位。 */
export type UserLevelsDoc = UserLevels & {
  [K in `xpFrom_${string}`]?: number;
};

/** LevelRoles：等級 → 身分組對應。唯一鍵是 (guildId, level)。
 *  沒有任何資料時，levelRoles.getMappingForGuild() 會退回 config 的 levelSystem.levelRoles。 */
export interface LevelRole {
  guildId: string;
  level: number;
  roleId: string;
  createdAt?: Date;
  updatedAt?: Date;
}

/** LevelTransactions：每次發 XP 的流水帳（純紀錄，有 TTL）。
 *  amount 是套完倍率後的實發值。date 是重置時區的 ISO 日期字串。 */
export interface LevelTransaction {
  userId: string;
  guildId: string;
  amount: number;
  source: string;
  meta?: Record<string, unknown>;
  date: string;
  createdAt?: Date;
}
