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
  /** 2 = 朋友留下來才分兩期發獎；沒有這欄的是加入當下就發完的舊紀錄 */
  plan?: 2;
  firstPaidAt?: Date;
  secondPaidAt?: Date;
  /** 稱號和限定顏色都發完了 */
  perksPaidAt?: Date;
  /** 同鄉第一次一起打完遠征、補給已發 */
  partnerPaidAt?: Date;
  /** 那次邀請人也有拿（用來算每月上限） */
  partnerInviterPaid?: boolean;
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
