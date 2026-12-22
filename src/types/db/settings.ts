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
