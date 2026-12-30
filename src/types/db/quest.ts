// 任務系統三張表：QuestProgress / QuestAssignments / QuestSettings。
//
// period 是「當期 token」而不是日期：daily 用 YYYY-MM-DD、weekly 用 ISO 週（2026-W19）、
// 限時活動任務用 `evt-<活動 id>`，全部由 questService.periodKey() 統一產生。

/**
 * 一位玩家、一個任務、一個週期的進度。唯一鍵是 (userId, guildId, questId, period)。
 * 里程碑（完成 N 個任務額外送獎勵）也借用這張表，用 milestone 標記。
 */
export interface QuestProgress {
  userId: string;
  guildId: string;
  questId: string;
  period: string;
  /** 已 cap 在 target 上，不追蹤超出的部分。 */
  progress?: number;
  /** 一旦達標就永遠為 true，避免事後上調 target 把已完成翻回未完成。 */
  completed?: boolean;
  claimed?: boolean;
  claimedAt?: Date;
  /** 開鎮搬遷代領後還沒入帳的獎勵，入帳後移除 */
  migration_due?: { coins: number; source: string };
  /** 這筆是里程碑而不是正式任務。 */
  milestone?: boolean;
  /** 累計型任務（金額 / 分鐘數）的累計值，key 由各任務自己決定（例：sellValue）。 */
  meta?: Record<string, number>;
  createdAt?: Date;
  updatedAt?: Date;
}

export type QuestTier = "daily" | "weekly";

/** 玩家當期被指派到哪幾個任務。唯一鍵是 (userId, guildId, tier, period)。 */
export interface QuestAssignment {
  userId: string;
  guildId: string;
  tier: QuestTier;
  period: string;
  /** 當期指派的 questId；重抽是就地把某個元素換掉（`quests.$`）。 */
  quests: string[];
  skipped: string[];
  /** 重抽與跳過共用同一個次數上限，所以兩個計數要一起看。 */
  rerollsUsed: number;
  skipsUsed: number;
  createdAt?: Date;
  updatedAt?: Date;
}

/** 任務完成 DM 通知開關。唯一鍵是 (userId, guildId)。只有明確存成 false 才算關閉。 */
export interface QuestSettings {
  userId: string;
  guildId: string;
  dmNotify?: boolean;
  createdAt?: Date;
  updatedAt?: Date;
}
