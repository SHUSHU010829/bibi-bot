// 鎮上任務的判定規則（不碰資料庫）。
import { town } from "../../../config";

export interface GoalState {
  id: string;
  name: string;
  target: number;
  social: boolean;
  progress: number;
}

export function weeklyVerdict(goals: GoalState[], activePlayers: number) {
  const { weeklyNeed, socialNeed, socialMinActive } = town.quests;
  const done = goals.filter((g) => g.progress >= g.target);
  // 鎮上人太少時找不到人互動，取消「至少幾個要和別人有關」
  const needSocial = activePlayers < socialMinActive ? 0 : socialNeed;
  const social = done.filter((g) => g.social).length;
  return { done: done.length, social, needSocial, complete: done.length >= weeklyNeed && social >= needSocial };
}

/** 每人每天固定一張鎮民委託 */
export function requestFor(userId: string, day: string) {
  let hash = 0;
  for (const ch of `${userId}|${day}`) hash = (hash * 31 + ch.charCodeAt(0)) >>> 0;
  return town.quests.requests[hash % town.quests.requests.length];
}
