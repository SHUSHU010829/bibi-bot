import type { ObjectId } from "mongodb";

export type ReminderKind = "personal" | "group";

/** 重複規則；"none" 代表只響一次。 */
export type ReminderRepeat =
  | "none"
  | "daily"
  | "weekdays"
  | "weekends"
  | "weekly"
  | "biweekly"
  | "monthly"
  | "quarterly"
  | "halfyear"
  | "yearly";

export interface ReminderParticipant {
  userId: string;
  leadMinutes: number;
  nagMinutes: number;
  nagCount: number;
  joinedAt: Date;
}

/** Reminders：一筆提醒（個人 / 揪團），只存來源狀態，加成與下一次時間都是算出來的。 */
export interface ReminderDoc {
  _id?: ObjectId;
  kind: ReminderKind;
  guildId: string;
  channelId: string;
  messageId: string | null;
  ownerId: string;
  title: string;
  note: string;
  repeat: ReminderRepeat;
  repeatUntil: Date | null;
  anchorAt: Date;
  occurrenceIndex: number;
  dueAt: Date;
  defaultLeadMinutes: number;
  participants: ReminderParticipant[];
  finished: boolean;
  finishedAt?: Date;
  createdAt: Date;
}

export type ReminderJobKind = "advance" | "lead" | "due" | "nag";

/** ReminderJobs：排好的單次任務，每分鐘 tick 撈 fireAt 已到者，原子刪除後執行。 */
export interface ReminderJobDoc {
  _id?: ObjectId;
  reminderId: ObjectId;
  /** advance 任務不屬於特定參加者。 */
  userId: string | null;
  kind: ReminderJobKind;
  fireAt: Date;
  occurrenceAt: Date;
  nagIndex?: number;
  snoozed?: boolean;
}

/** NotifySettings：私訊提醒的總開關，(userId, guildId) 唯一。沒有紀錄視為開啟。 */
export interface NotifySettingsDoc {
  _id?: ObjectId;
  userId: string;
  guildId: string;
  masterEnabled?: boolean;
  createdAt?: Date;
  updatedAt?: Date;
}

/** CooldownReminders：打工／挖礦／火箭等冷卻到點的 DM 訂閱，(userId, guildId, type) 唯一。 */
export interface CooldownReminderDoc {
  _id?: ObjectId;
  userId: string;
  guildId: string;
  type: string;
  enabled: boolean;
  readyAt: number;
  notified: boolean;
  createdAt?: Date;
  updatedAt?: Date;
}
