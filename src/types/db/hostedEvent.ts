import type { ObjectId } from "mongodb";

/** 社群活動（/活動）與募資活動共用一個 collection，用 funding 欄位區分。 */
export type HostedEventStatus =
  | "PENDING_REVIEW"
  | "FUNDRAISING"
  | "RECRUITING"
  | "SETTLED"
  | "CANCELLED"
  | "REJECTED";

/** 募資獎池裡的一項物品；value 是 itemRegistry 的物品值。 */
export interface EventItemPoolEntry {
  value: string;
  qty: number;
}

export interface EventWinner {
  userId: string;
  rank: number;
  /** 稅前獎金。 */
  prize: number;
  prizeNet: number;
  prizeFee: number;
  items: EventItemPoolEntry[];
}

export interface HostedEventFunding {
  /** 選填：只影響卡片上的進度條。 */
  goal?: number | null;
  raised: number;
  itemPool: EventItemPoolEntry[];
  donorCount: number;
  days: number;
  /** 通過審核時才寫入。 */
  deadline?: Date | null;
  hostRetentionPct: number;
  reviewChannelId: string;
  reviewMessageId?: string | null;
  approvedBy?: string;
  approvedAt?: Date;
  rejectedBy?: string;
  rejectedAt?: Date;
  rejectReason?: string | null;
  /** 募資轉報名時定下來的主辦人保留額。 */
  retentionAmount?: number;
  closedAt?: Date;
  retentionPaidAt?: Date;
}

export interface HostedEventDoc {
  _id?: ObjectId;
  eventId: string;
  guildId: string;
  /** 募資活動在通過審核前還沒有卡片。 */
  channelId: string | null;
  messageId: string | null;
  hostId: string;
  hostName: string;
  name: string;
  description: string | null;
  prizePool: number;
  rankCount: number;
  minParticipants: number;
  maxParticipants: number | null;
  participants: string[];
  status: HostedEventStatus;
  recruitmentClosed?: boolean;
  /** 只有募資活動有。 */
  funding?: HostedEventFunding;
  winners?: EventWinner[];
  totalPaid?: number;
  prizeFeeTotal?: number;
  refundFee?: number;
  refundNet?: number;
  refundFeeRate?: number;
  /** 募資活動取消時的退款結果摘要。 */
  fundRefund?: {
    donorCount: number;
    refundedCoins: number;
    refundedItems: number;
  };
  settledAt?: Date;
  cancelledAt?: Date;
  cancelledBy?: string;
  rejectedAt?: Date;
  createdAt: Date;
  updatedAt: Date;
}

/** 募資的每一筆贊助紀錄；退款時把 refundedAt 補上，不刪掉紀錄。 */
export interface EventFundDonationDoc {
  _id?: ObjectId;
  eventId: string;
  guildId: string;
  userId: string;
  username: string;
  kind: "coin" | "item";
  /** kind === "coin" 才有。 */
  coins?: number;
  /** kind === "item" 才有。 */
  itemValue?: string;
  qty?: number;
  createdAt: Date;
  refundedAt: Date | null;
}
