// 魔王結算流程在模組之間傳遞的型別。
//
// 獨立一支（不住在 bossEngine）的理由：bossRewards 與 bossAnnouncer 都要用 Settlement，
// 但它們是被 bossEngine / bossSettlement 呼叫的下游，型別若放在 bossEngine 就會
// 「下游 import 上游」。這支沒有任何 import，純型別，誰都可以拿。

import type { BossEventDoc } from "../../types/db";

/** 參加獎的一檔（config: boss.rewards.participation.tiers[]） */
export interface ParticipationTier {
  minDamage: number;
  emoji: string;
  name: string;
  coins: number;
  xp: number;
  rare: number;
  diamond: number;
}

/** 討伐評價（config: boss.grades[]） */
export interface BossGrade {
  key: string;
  emoji: string;
  label: string;
  killed?: boolean;
  minRemainingMinutes?: number;
  minClearRatio?: number;
}

/**
 * 結算時每位參戰者一列。
 *
 * 後面那幾個欄位是「組好之後才補上的」：尾刀 / 首刀獎由 settleBoss 回頭塞，
 * 經驗值與公會貢獻由 bossRewards 發獎時塞（公告要印實際發出去的數字）。
 * 所以是選填，不是每個人都有。
 */
export interface BossPayout {
  userId: string;
  username?: string;
  damage: number;
  counters?: number;
  attacks?: number;
  rank: number;
  /** 單條血場的排名分紅（分段血條場是 0，獎勵在打爆當下就發掉了） */
  share: number;
  /** 分段血條場在每條血打爆當下已入帳的金幣 */
  barCoins?: number;
  barRare?: number;
  rareReward: number;
  diamondReward?: number;
  killBonus: number;
  participation: ParticipationTier | null;

  killerBonus?: number;
  killerRare?: number;
  firstStrikeBonus?: number;

  // bossRewards 發獎時回填
  participationXp?: number;
  xpBonus?: number;
  guildContribution?: number;
  guildClubName?: string;
}

/** 一個公會在這場的聚合結果（公告的公會榜用） */
export interface BossGuildAggregate {
  guild_club_id: string;
  name: string;
  level?: number;
  damage: number;
  contributors: number;
  treasuryAdded: number;
  treasuryLocked: number;
  treasuryUnlocked: number;
}

/** config: boss.guildSync */
export interface BossGuildSyncCfg {
  enabled?: boolean;
  damageContributionRatio?: number;
  damageTreasuryRatio?: number;
  killerTreasuryRatio?: number;
  mvpTreasuryRatio?: number;
  treasuryLockHours?: number;
}

/**
 * settleBoss 的結果，一路傳給 bossRewards.distribute 與 bossAnnouncer.announceSettlement。
 * guildAggregates / guildSync 由 distribute 回填（公告要印公會榜），所以是選填。
 */
export interface BossSettlement {
  bossDoc: BossEventDoc;
  killed: boolean;
  /** 至少打爆一條血（或擊殺）才發排名獎；全程 0 條就只有參加獎 */
  rewarded: boolean;
  barMode: boolean;
  barsBroken: number;
  barsTotal: number;
  clearRatio: number;
  grade: BossGrade | null;
  killerUserId: string | null;
  payouts: BossPayout[];
  totalDamage: number;
  totalPool: number;
  mvpUserId: string | null;
  comboMvpUserId: string | null;
  punchingBagUserId: string | null;
  killerBonus: number;
  killerRare: number;
  firstStrikerUserId: string | null;
  firstStrikeBonus: number;

  guildAggregates?: BossGuildAggregate[];
  guildSync?: BossGuildSyncCfg;
}
