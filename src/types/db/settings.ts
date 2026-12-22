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
export interface SuggestionPanelsDoc {
  _id?: string;
  /** 頻道 id -> 該頻道的面板設定 */
  panels: Record<string, Record<string, unknown>>;
  /**
   * 頻道 id -> 待刪除紀錄。目前全專案只有 suggestionScheduler 在讀與清除，
   * 沒有任何地方會寫入（排程建議頻道刪除的入口已經不存在）。
   */
  pendingDeletions: Record<string, { deleteAt: string | Date; guildId: string }>;
}
