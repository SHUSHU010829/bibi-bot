// leveling 的跨模組型別。
// 放在這裡而不是各模組自己 export：grantXp、grantActivityXp、levelRoles、badgeChecker、
// levelUpAnnouncer 都是 `export =` 單一函式的模組，沒辦法同時 export 型別。

import type { SendableChannels } from "discord.js";
import type { MemberLike } from "../../utils/memberRoles";
import type { WithId } from "mongodb";
import type { Badge } from "./badgeDefinitions";
import type { UserLevelsDoc } from "../../types/db";

export interface GrantXpOpts {
  userId: string;
  guildId: string;
  username?: string;
  avatarHash?: string | null;
  amount: number;
  source: string;
  /** 計數欄位名；沒給就用 `xpFrom_<source>`。 */
  counterField?: string;
  meta?: Record<string, unknown>;
  channel?: SendableChannels | null;
  member?: MemberLike;
  incrementMessages?: boolean;
  incrementVoiceMinutes?: number;
  incrementReactionsReceived?: number;
}

export interface GrantXpResult {
  before: number;
  after: number;
  doc: WithId<UserLevelsDoc>;
  newBadges: Badge[];
  /** 套倍率前的原始 XP。 */
  baseAmount: number;
  /** 實際入帳的 XP（已套倍率）。 */
  grantedAmount: number;
  eventNames: string[];
  multiplier: number;
  eventMultiplier: number;
  twitchSubName: string | null;
  twitchSubMultiplier: number;
  boostBonusName: string | null;
  boostBonusMultiplier: number;
}

export interface ActivityXpCtx {
  userId: string;
  guildId: string;
  username?: string;
  avatarHash?: string | null;
  /** 呼叫端已經 roll 好的總量（連續挖礦 / 釣魚 / 一鍵收成匯總）；沒給就即時 roll。 */
  amount?: number;
  meta?: Record<string, unknown>;
  channel?: SendableChannels | null;
  member?: MemberLike;
}

export interface LevelUpAnnounceOpts {
  member?: MemberLike;
  guildId: string;
  channel?: SendableChannels | null;
  beforeLevel: number;
  afterLevel: number;
  after: WithId<UserLevelsDoc>;
  newBadges?: Badge[];
}
