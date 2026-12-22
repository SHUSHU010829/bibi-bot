// 任務系統跨模組共用的型別。
// 放在這裡而不是各模組自己 export：applyQuestHooks / notifyQuestClaim / notifyQuestReady
// 都是 `export =` 單一函式的模組，沒辦法同時 export 型別。

import type { APIUser, RepliableInteraction, User } from "discord.js";
import type { MemberLike } from "../../utils/memberRoles";
import type { GrantedItem, RewardItems } from "./questRewards";

/** 一個任務鉤點：type 'meta' 走累計型（addMetaValue），其餘走次數型（incrementProgress）。 */
export interface QuestHook {
  questId: string;
  type?: string;
  delta?: number;
  /** type === "meta" 時要累計到 meta 的哪個 key。 */
  key?: string;
}

/** 指令層觸發任務時的呼叫端資訊。 */
export interface QuestHookCtx {
  interaction?: RepliableInteraction | null;
  /** 被動事件來源的 member.user 可能是 APIUser（沒有 send()），DM 前要先確認 */
  user?: User | APIUser | null;
  userId?: string;
  guildId?: string | null;
  member?: MemberLike;
  username?: string;
}

/** 已自動入帳的任務（notifyQuestClaim），或剛達標待領的任務（notifyQuestReady）。 */
export interface QuestNotifyPayload {
  id: string;
  name: string;
  reward: number;
  rewardItems?: RewardItems;
  period?: string;
}

export type { GrantedItem, RewardItems };
