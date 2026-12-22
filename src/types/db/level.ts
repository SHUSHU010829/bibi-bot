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
  customCardNumber?: string;
  gameTitles?: string[];
  gameTitleMeta?: GameTitleMeta[];

  createdAt?: Date;
  updatedAt?: Date;
}

/** grantXp 會依 source 動態累計 `xpFrom_<source>` 計數欄位。 */
export type UserLevelsDoc = UserLevels & {
  [K in `xpFrom_${string}`]?: number;
};
