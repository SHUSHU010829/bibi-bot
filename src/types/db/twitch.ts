import type { ObjectId } from "mongodb";

/** TwitchLiveState：_id 是實況主 login（小寫），存上一次已通知的 streamId。 */
export interface TwitchLiveStateDoc {
  _id: string;
  lastStreamId?: string | null;
  notifiedAt?: Date;
  displayName?: string | null;
  title?: string | null;
  gameName?: string | null;
  startedAt?: Date | string | null;
}

/** TwitchScoreFlushes：一場直播的聊天分數結算紀錄（TTL 見 connectDb）。
 *  sessionId 唯一，是 /api/twitch-chat-score 重送時的冪等鍵。 */
export interface TwitchScoreFlushDoc {
  _id?: ObjectId;
  sessionId: number;
  channel: string | null;
  channelId: string | null;
  appliedUserCount: number;
  skippedUserCount: number;
  belowThresholdCount: number;
  totalScoreCount: number;
  appliedXpTotal: number;
  appliedCoinTotal: number;
  rankingPayouts: Array<{
    rank: number;
    login: string;
    userId: string;
    bonus: number;
  }>;
  flushedAt: Date;
}
