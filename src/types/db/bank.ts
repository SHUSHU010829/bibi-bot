// 銀行五個 collection 的 document 型別：金庫、黃金定存、金幣定存、信用分、貸款。
//
// 欄位名照 DB 原樣（camelCase），$set 的 key 必須字面對應。

/**
 * GoldHoldings。每人每 guild 一筆（純金金庫）。
 *
 * 只存來源，不存結果：units（克）+ costBasis（總成本）是來源，均價與未實現損益
 * 都在讀取時算（getPosition）；容量也是 compute-on-read（getCapacity 吃信用評等）。
 * overCap* 三個欄位是「這個金庫自己的寬限期狀態」，不是玩家當前狀態換算出的加成，
 * 所以存欄位是對的（見 vaultGraceService 的註解）。
 */
export interface GoldHoldingDoc {
  userId: string;
  guildId: string;
  /** 持有克數 */
  units?: number;
  /** 累計入庫成本（移動平均的分子） */
  costBasis?: number;
  /** 其中自己精煉的克數；賣出時先算這部分，和黃金礦共用每週打折 */
  refinedUnits?: number;
  /** 超出容量的處理期限；沒超額時被 $unset */
  overCapDeadline?: Date;
  overCapNotifiedAt?: Date;
  overCapRemindedAt?: Date;
  username?: string;
  createdAt?: Date;
  updatedAt?: Date;
}

/** 黃金定存的狀態。early_claimed = 提前解約（扣違約克數）。 */
export type GoldDepositStatus = "active" | "claimed" | "early_claimed";

/** GoldDeposits。鎖倉中的克數也算佔用金庫容量（getLockedUnits）。 */
export interface GoldDepositDoc {
  depositId: string;
  userId: string;
  guildId: string;
  units: number;
  days: number;
  rate: number;
  interestUnits: number;
  /** 鎖倉時從金庫帶走的成本，領回時原樣還原 */
  costBasis: number;
  /** 鎖倉時帶走的精煉克數，領回時還原 */
  refinedUnits?: number;
  status: GoldDepositStatus;
  createdAt: Date;
  maturesAt: Date;
  claimedAt?: Date;
  payoutUnits?: number;
  penaltyUnits?: number;
}

/** 金幣定存的狀態。 */
export type CoinDepositStatus = "active" | "claimed" | "early_claimed";

/** CoinDeposits。金幣定存，到期領回本金 + 利息。 */
export interface CoinDepositDoc {
  depositId: string;
  userId: string;
  guildId: string;
  username?: string;
  principal: number;
  days: number;
  rate: number;
  interest: number;
  status: CoinDepositStatus;
  createdAt: Date;
  maturesAt: Date;
  claimedAt?: Date;
  payout?: number;
  penaltyAmount?: number;
}

/**
 * CreditProfiles。信用分。
 *
 * 只存累積分數這個來源：額度 / 次數 / 定存加開 / 貸款額度 / 金庫加成一律由
 * creditService 讀取時以 tier 換算，伺服器年資加成也是讀取時即時算。
 */
export interface CreditProfileDoc {
  userId: string;
  guildId: string;
  score: number;
  /** 今日增益的日期（ISO date，依 coinSystem.daily.resetTimezone） */
  gainDate?: string | null;
  gainToday?: number;
  /** 洗幣標記的日期，一天最多扣一次 */
  suspiciousFlagDate?: string | null;
  createdAt?: Date;
  updatedAt?: Date;
}

/** 貸款狀態。defaulted = 逾期超過寬限天數，封鎖新貸款直到還清。 */
export type LoanStatus = "active" | "repaid" | "defaulted";

/** Loans。憑信用分額度借款，到期一次還本息。 */
export interface LoanDoc {
  loanId: string;
  userId: string;
  guildId: string;
  principal: number;
  interest: number;
  interestRate: number;
  /** 應還總額；逾期每日加罰會 $inc 到這個欄位上 */
  dueAmount: number;
  paid: number;
  overdueDays: number;
  status: LoanStatus;
  disbursedAt: Date;
  dueAt: Date;
  repaidAt?: Date;
  updatedAt?: Date;
}

/** 可疑金流告警的種類 */
export type SuspicionKind = "pair" | "ring" | "market";

/** 告警 embed 的欄位（也原樣存進 CreditFlags 文件） */
export interface SuspicionField {
  name: string;
  value: string;
  inline?: boolean;
}

/**
 * CreditFlags。可疑金流告警的紀錄；扣掉的信用分可由「誤報，復原扣分」按鈕還原
 * （events/interactionCreate/handleCreditRestoreButton），所以 deltas 要留得住。
 */
export interface CreditFlagDoc {
  flagId: string;
  guildId: string;
  kind: SuspicionKind;
  description: string;
  fields: SuspicionField[];
  /** userId → 本次實際扣掉的分（負數） */
  deltas: Record<string, number>;
  restored: boolean;
  createdAt: Date;
  /** 以下三個欄位只有按過「誤報復原」的紀錄才有 */
  restoredBy?: string;
  restoredAt?: Date;
}
