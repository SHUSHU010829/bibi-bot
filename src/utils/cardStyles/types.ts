import type { LevelTier } from "../levelTier";

// 錢包卡 / 等級卡共用的資料形狀。每個風格模組的 wallet() 與 level() 都吃這一份，
// 欄位幾乎都選填：風格之間顯示的欄位不盡相同，呼叫端也只會給自己那張卡要的資料。

export interface CardBadge {
  emoji?: string;
  id?: string;
  key?: string;
  name?: string;
}

/**
 * 注意 `tier` 在兩張卡是不同東西：錢包卡是贊助等級字串（standard / premium /
 * platinum），等級卡是 levelTier 的 LevelTier 物件。所以兩個介面各自宣告。
 */
export interface CardDataBase {
  username?: string;
  userId?: string;
  guildId?: string;
  totalCoins?: number;
  lifetimeCoins?: number;
  /** 卡號末四碼（錢包卡右下的 mono 字樣） */
  cardNo?: string | number;
  /** 玩家自訂卡號（贊助者風格用） */
  cardNumber?: string | null;
  styleId?: string | null;
  /** 舊欄位：以前用 theme 帶風格，保留相容 */
  theme?: { styleId?: string; themeId?: string };
}

export interface WalletCardData extends CardDataBase {
  /** 贊助等級：standard / premium / platinum */
  tier?: string | null;
}

export interface LevelCardData extends CardDataBase {
  /** 等級徽章（levelTier.getTier() 的回傳值） */
  tier?: LevelTier;
  avatarUrl?: string;
  avatarDataUri?: string | null;
  level?: number;
  currentLevelXp?: number;
  xpToNextLevel?: number;
  /** 0~1 的進度 */
  progress?: number;
  totalXp?: number;
  rank?: number | null;
  totalUsers?: number;
  title?: string | null;
  streak?: number;
  streakFreezes?: number;
  totalMessages?: number;
  totalVoiceMinutes?: number;
  badges?: CardBadge[];
  cardAccent?: string | null;
}

/** 每個風格模組對外的形狀（cardStyles/index 的 STYLES 值） */
export interface CardStyleModule {
  wallet: (data: WalletCardData) => string;
  level: (data: LevelCardData) => string;
  COLORS: Record<string, string>;
}
