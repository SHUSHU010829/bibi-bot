// UserLevels：等級、XP、簽到、徽章、稱號、卡面主題。寫入主入口是 features/leveling/grantXp.js。

export interface UserLevels {
  userId: string;
  guildId: string;
  totalXp: number;
  level?: number;
  username?: string;
  avatarHash?: string | null;

  // 簽到
  streak?: number;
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
  gameTitles?: unknown[];
  gameTitleMeta?: Record<string, unknown>;

  createdAt?: Date;
  updatedAt?: Date;
}

/** grantXp 會依 source 動態累計 `xpFrom_<source>` 計數欄位。 */
export type UserLevelsDoc = UserLevels & {
  [K in `xpFrom_${string}`]?: number;
};
