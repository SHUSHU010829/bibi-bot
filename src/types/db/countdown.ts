import type { ObjectId } from "mongodb";

/**
 * Countdowns：一般倒數（里程碑播報）與期間提醒（mode = "interval"）共用一個 collection。
 * targetAt 在期間提醒裡沿用為「結束時間」，好讓列表排序與剩餘天數共用同一個欄位。
 */
export interface CountdownDoc {
  _id?: ObjectId;
  /** 只有期間提醒會寫 "interval"，一般倒數不帶這個欄位。 */
  mode?: string;
  guildId: string;
  channelId: string;
  createdBy: string;
  /** 一般玩家建立的：播報時不標記任何人，並署名建立者。 */
  byPlayer?: boolean;
  title: string;
  description: string;
  targetAt: Date;
  /** 一般倒數：已播報過的里程碑天數。 */
  announced?: number[];
  finished: boolean;
  finishedAt?: Date;
  createdAt: Date;

  // 以下只有 mode === "interval" 才有
  startAt?: Date;
  endAt?: Date;
  /** 每日時段（分鐘，自 00:00 起算）；start > end 視為跨午夜。 */
  dailyStartMin?: number;
  dailyEndMin?: number;
  intervalMinutes?: number;
  nextAt?: Date;
  sentCount?: number;
  lastSentAt?: Date;
}
