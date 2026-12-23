import type { ObjectId } from "mongodb";

/** computePerksSummary() 的字串清單，或 SKU 商品的摘要物件。 */
export type DonationPerks =
  | string[]
  | { sku?: string | null; name?: string; item?: string; qty?: number };

/** DonationSessions：website 建立付款時開的 session，code 唯一。 */
export interface DonationSessionDoc {
  _id?: ObjectId;
  sessionId: string;
  code: string;
  userId: string;
  guildId: string;
  amountNtd: number;
  platform: string;
  /** 獨立小額商品（donation.skus 的 key）；一般方案抖內為 null */
  sku?: string | null;
  status: "pending" | "completed" | "expired";
  createdAt: Date;
  expiresAt: Date;
  /** status 翻 completed 時寫入 */
  completedAt?: Date;
  tradeNo?: string;
  /** donationSessionExpiryScheduler 掃到逾期時寫入 */
  expiredAt?: Date;
}

/**
 * DonationRecords：實際付款後的發放紀錄，tradeNo 唯一（webhook 重送的冪等鍵）。
 * `*Granted` 旗標由 grantDonationPerks / grantSkuPerks 回傳後才寫回。
 */
export interface DonationRecordDoc {
  _id?: ObjectId;
  tradeNo: string;
  /** 人工補發沒有 session */
  sessionId: string | null;
  userId: string;
  guildId: string;
  amountNtd: number;
  /** 方案 id；未達門檻或走 SKU 時為 null */
  tierId?: string | null;
  /** 走 SKU 商品時的 donation.skus key */
  skuId?: string | null;
  platform: string;
  patronName: string;
  patronNote: string;
  perks: DonationPerks | null;
  grantedAt: Date;
  coinsGranted: boolean;
  roleGranted: boolean;
  itemsGranted: boolean;
  buffGranted: boolean;
  themeGranted: boolean;
  titleGranted: boolean;
  announced: boolean;
  /** 人工補發時選擇不公告，查詢面板據此把 announced 顯示為「不適用」 */
  announceSkipped?: boolean;
  dmSent: boolean;
  /** 限時身分組：donationRoleExpiryScheduler 靠這三個欄位掃到期 */
  roleId?: string;
  roleExpiresAt?: Date | null;
  roleRemoved?: boolean;
  roleRemovedAt?: Date;
  /** 掃到期時同一個 (user, role) 還有其他有效紀錄，所以沒真的移除 */
  roleStillValid?: boolean;
  /** 由 unmatched 補發而來 */
  resolvedFromUnmatched?: boolean;
  resolvedBy?: string;
  /** /donation-admin direct 之類的人工補發 */
  manualGrantBy?: string;
  updatedAt?: Date;
}

/** UnmatchedDonations：code 對不到 session 的付款，等人工補發。tradeNo 唯一。 */
export interface UnmatchedDonationDoc {
  _id?: ObjectId;
  tradeNo: string;
  platform: string;
  amountNtd: number;
  patronName: string;
  patronNote: string;
  codeAttempt: string | null;
  resolved: boolean;
  createdAt: Date;
  resolvedAt?: Date;
  resolvedBy?: string;
  resolveReason?: string;
  /** dashboard 後台補發寫 resolveUserId，/donation-admin 寫 resolvedTo（同義） */
  resolveUserId?: string;
  resolvedTo?: string;
  note?: string;
}
