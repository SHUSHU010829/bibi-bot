import type { ObjectId } from "mongodb";

/**
 * UserSettings：(userId, guildId) 唯一。
 * publicProfile 沒有紀錄時視為 true，只有明確存成 false 才算關閉。
 */
export interface UserSettingsDoc {
  _id?: ObjectId;
  userId: string;
  guildId: string;
  publicProfile?: boolean;
  createdAt?: Date;
  updatedAt?: Date;
}

/** RolePanels：整份角色面板設定存成單一文件，_id 固定是 "rolePanels"。 */
export interface RolePanelsDoc {
  _id?: string;
  roles: { name: string; roleId: string; emoji?: string }[];
  /** 已發出的面板訊息 id -> true */
  panels: Record<string, boolean>;
  targetChannelId: string;
}

/** SuggestionPanels：整份建議面板設定存成單一文件，_id 固定是 "suggestionPanels"。 */
/** 一個建議面板的設定；欄位以 suggestionSetup 實際寫入的為準 */
export interface SuggestionPanel {
  messageId: string;
  channelId: string;
  guildId: string;
  title: string;
  description: string;
  /** config.suggestion.categoryId 有可能是空字串 */
  categoryId: string;
  supportRoleId: string;
  /** ISO 字串 */
  createdAt: string;
  createdBy: string;
}

/** 待刪除的建議頻道紀錄 */
export interface SuggestionPendingDeletion {
  deleteAt: string | Date;
  guildId: string;
}

export interface SuggestionPanelsDoc {
  _id?: string;
  /** 頻道 id -> 該頻道的面板設定。寫入點只有 features/ticket/handlers/suggestionSetup */
  panels: Record<string, SuggestionPanel>;
  /**
   * 頻道 id -> 待刪除紀錄。目前全專案只有 suggestionScheduler 在讀與清除，
   * 沒有任何地方會寫入（排程建議頻道刪除的入口已經不存在）。
   */
  pendingDeletions: Record<string, SuggestionPendingDeletion>;
}
