import type { ObjectId } from "mongodb";

/** InviteRecords：一位被邀請者一筆，(guildId, inviteeId) 唯一。 */
export interface InviteRecordDoc {
  _id?: ObjectId;
  guildId: string;
  inviterId: string;
  inviteeId: string;
  inviteCode: string | null;
  joinedAt: Date;
  leftAt: Date | null;
  status: "active" | "left" | "clawed_back";
  rewardGranted: number;
  activeCountBefore: number;
  cappedByDaily: boolean;
  clawedBackAt: Date | null;
  clawedBackAmount?: number;
}

/**
 * InviteCache：每個邀請碼目前的使用次數，(guildId, code) 唯一。
 * vanity URL 的 code 存成 `__vanity__:<code>`。
 */
export interface InviteCacheDoc {
  _id?: ObjectId;
  guildId: string;
  code: string;
  uses: number;
  inviterId: string | null;
  vanity: boolean;
  updatedAt: Date;
}
