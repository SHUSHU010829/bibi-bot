import { comeback } from "../../../config";
import type { ComebackGift, ComebackState } from "../../../types/db";
import { DAY_MS } from "../playHistory";

export const cfg = () => comeback;

/**
 * 這次回來是從什麼時候開始算；還不能領就回傳 null。
 * plays 是近 windowDays + awayDays 天的遊玩時間，由早到晚。
 */
export function returnedAt(plays: number[], now = Date.now()): number | null {
  const first = plays.find((at) => at >= now - cfg().windowDays * DAY_MS) ?? now;
  return plays.some((at) => at < first && at >= first - cfg().awayDays * DAY_MS) ? null : first;
}

export const deadline = (state: ComebackState): number => state.claimed_at.getTime() + cfg().windowDays * DAY_MS;

/** 出勤日數已經達到、還沒發的禮物 */
export const dueGifts = (state: ComebackState, sortieDays: number): Exclude<ComebackGift, "friend">[] =>
  (["day2", "day3"] as const).filter((gift, i) => sortieDays >= i + 2 && !state.paid.includes(gift));

export const isFinished = (state: ComebackState): boolean =>
  state.paid.includes("day2") && state.paid.includes("day3") && (state.pack === "solo" || state.paid.includes("friend"));
