// 活動量統計三張表：MessageStats / VoiceStats / ChannelActivity。
// date 是 Asia/Taipei 的 ISO 日期字串（YYYY-MM-DD），不是 Date——所有 $match 都靠字串比大小，
// 時區換算只在寫入與查詢條件組裝時做一次（見 events/messageCreate/messageStats）。

/** 一位使用者在一個頻道、一天內的訊息數。唯一鍵是 (userId, guildId, channelId, date)。 */
export interface MessageStat {
  userId: string;
  guildId: string;
  channelId: string;
  date: string;
  messageCount?: number;
  username?: string;
  channelName?: string;
  /** TTL 索引的依據欄位。 */
  lastMessageAt?: Date;
}

/** 一段語音停留紀錄，離開頻道時才寫入（未滿 1 分鐘不記）。 */
export interface VoiceStat {
  userId: string;
  guildId: string;
  channelId: string;
  date: string;
  username?: string;
  channelName?: string;
  joinedAt?: Date;
  /** TTL 索引的依據欄位。 */
  leftAt?: Date;
  durationMinutes?: number;
}

/** 一個頻道一天的訊息數與活躍人數。唯一鍵是 (channelId, guildId, date)。 */
export interface ChannelActivity {
  channelId: string;
  guildId: string;
  date: string;
  messageCount?: number;
  /** $addToSet 累積當天發過言的使用者 id。 */
  activeUsers?: string[];
  channelName?: string;
  /** TTL 索引的依據欄位。 */
  lastActivityAt?: Date;
}

/** 指令使用量（每 10 分鐘由 commandUsageTracker 批次 flush）。唯一鍵是 name。 */
export interface CommandStat {
  name: string;
  count?: number;
  firstUsedAt?: Date;
  lastUsedAt?: Date;
}

/** 目前還在語音頻道裡的連線，重啟後用來接回原本的 joinedAt。唯一鍵是 (userId, guildId)。 */
export interface VoiceSession {
  userId: string;
  guildId: string;
  channelId?: string;
  username?: string;
  /** 毫秒 timestamp（Date.now()），不是 Date。 */
  joinedAt?: number;
  createdAt?: Date;
  updatedAt?: Date;
}
