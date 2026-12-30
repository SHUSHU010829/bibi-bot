import type { ObjectId } from "mongodb";

/** SupportKeys：其他伺服器自備的 Claude API 金鑰。只存 AES-256-GCM 密文。 */
export interface SupportKeyDoc {
  _id?: ObjectId;
  guildId: string;
  /** base64：iv(12) + tag(16) + 密文 */
  encrypted: string;
  /** 金鑰末四碼，讓管理員認得是哪一把 */
  hint: string;
  updatedBy: string;
  updatedAt: Date;
}

export type SupportReportKind = "bug" | "wish" | "unsorted";

/** open＝等管理員決定；accepted＝要處理；fixed / declined＝結案 */
export type SupportReportStatus = "open" | "accepted" | "fixed" | "declined";

export interface SupportReportTicket {
  channelId: string;
  at: Date;
  /** 這張單自己的說明；回報的主要說明寫的是別張單，或 AI 沒整理成功時才有 */
  note?: string;
}

/** SupportTakeovers：管理團隊已經接手的票務，AI 不再發言。 */
export interface SupportTakeoverDoc {
  _id?: ObjectId;
  guildId: string;
  channelId: string;
  expiresAt: Date;
}

/** SupportReports：從票務整理出的回報。不存回報者 ID，公開票務是匿名的。 */
export interface SupportReportDoc {
  _id?: ObjectId;
  guildId: string;
  kind: SupportReportKind;
  title: string;
  summary: string;
  status: SupportReportStatus;
  /** 同一個問題可能有好幾張單 */
  tickets: SupportReportTicket[];
  createdAt: Date;
  updatedAt: Date;
  /** 上次放進每日彙整的時間；之後有更新會再列一次 */
  digestedAt?: Date;
  decidedBy?: string;
  expiresAt?: Date;
}
