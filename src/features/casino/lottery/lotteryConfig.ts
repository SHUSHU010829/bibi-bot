// 樂透各期別的 config 取用只留這一份：runDraw / schedule / subscriptions / poolAnnouncer
// 原本各自寫一次 `casino?.lottery?.types?.[type] || {}`，型別上也各自是 any。
import { casino } from "../../../config";

export interface LotteryTypeConfig {
  enabled?: boolean;
  ticketPrice?: number;
  systemSeed?: number;
  secondPrizeFixed?: number;
  fourthPrizeFixed?: number;
  wheelingEnabled?: boolean;
  wheelingMaxCombinations?: number;
  drawWeekdays?: number[];
  drawHour?: number;
  bonusBall?: { enabled?: boolean; prize?: number };
  consecutiveBonus?: { enabled?: boolean; minRun?: number; prize?: number };
  parimutuel?: { jackpot?: number; second?: number; third?: number };
  fixedPrizes?: Record<string, number>;
}

export const lotteryConfig = () => casino?.lottery;

export const typeConfig = (lotteryType: string): LotteryTypeConfig =>
  (lotteryConfig()?.types as Record<string, LotteryTypeConfig | undefined>)?.[
    lotteryType
  ] || {};

/** 獎池播報門檻（幣）；沒設定的期別回空陣列。 */
export const poolMilestones = (lotteryType: string): number[] =>
  (lotteryConfig()?.poolMilestones as Record<string, number[] | undefined>)?.[
    lotteryType
  ] || [];
