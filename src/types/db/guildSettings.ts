import type { ObjectId } from "mongodb";

/**
 * GuildSettings：guildId 唯一，只存伺服器管理員改過的項目。
 * 沒有鍵＝沿用預設；頻道與身分組存 null＝明確不使用。
 */
export interface GuildSettingsDoc {
  _id?: ObjectId;
  guildId: string;
  modules?: Record<string, boolean>;
  channels?: Record<string, string | null>;
  roles?: Record<string, string | null>;
  /** 頻道桶 -> 允許使用的頻道；空陣列＝不限制 */
  commandChannels?: Record<string, string[]>;
  updatedBy?: string;
  createdAt?: Date;
  updatedAt?: Date;
}
