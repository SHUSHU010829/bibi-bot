// 世界事件（features/worldEvent/*）與全服旗標（features/serverFlags）的文件型別。
// 欄位是拿 worldEventService 的 tryOpenEvent insertOne、每一處 $set / $inc、
// worldEventScheduler 與 worldEventView 的讀取端逐一對過寫的。

/**
 * collecting（徵集中）→ buffing（達標，buff 生效中）→ ended
 * 主線活動（kind = mainline）給的是永久解鎖而不是會過期的 buff，
 * 所以達標後直接進 completed，不經過 buffing（見 applyProgress 的註解）。
 */
export type WorldEventState = "collecting" | "buffing" | "completed" | "ended";

/** buff：一般世界事件；mainline：跑好幾天、達標後寫 serverFlags 的主線活動；garden：每週固定的鎮民花圃 */
export type WorldEventKind = "buff" | "mainline" | "garden";

/** 達標後的獎勵；buffs 是 buff key → 整數百分比 */
export interface WorldEventRewards {
  buffs?: Record<string, number>;
  /** 花圃：貢獻百分比門檻 → 經驗，取達到的最高一階 */
  xpTiers?: { minPct: number; xp: number }[];
  /** 花圃：累積參與幾次成功 → 稱號 */
  titles?: { times: number; id: string }[];
  [key: string]: unknown;
}

/** WorldEvents：event_db_id 唯一（we_<8 hex>），同時間最多 concurrent 筆 collecting。 */
export interface WorldEventDoc {
  event_db_id: string;
  /** config.worldEvents.events[].id */
  event_id: string;
  kind: WorldEventKind;
  state: WorldEventState;
  started_at: Date;
  /** collecting 時是徵集截止；轉 buffing 時改寫成 buff 到期 */
  ends_at: Date;
  /** 物資 id → 還差多少，全部 <= 0 即達標 */
  requirements_remaining: Record<string, number>;
  /** 開場時的目標量，用來算貢獻百分比（總目標調整後門檻會等比縮放） */
  requirements_total: Record<string, number>;
  /** 物資 id → 每人每日投入上限，0 或不存在表示不限 */
  daily_limits: Record<string, number>;
  total_contributions: Record<string, number>;
  rewards: WorldEventRewards;
  label?: string;
  emoji?: string;
  description?: string;
  color?: number;
  updated_at?: Date;
  buff_started_at?: Date;
  completed_at?: Date;
  /** 花圃已領獎的人，避免重複發 */
  rewarded?: string[];
  rewarded_at?: Date;
  ended_at?: Date;
}

/** WorldEventContributions：每筆捐獻的明細，created_at 有 90 天 TTL（wec_ttl_90d）。 */
export interface WorldEventContribution {
  event_db_id: string;
  event_id: string;
  user_id: string;
  guild_id: string;
  item_id: string;
  qty: number;
  /** 三個來源加起來等於 qty；逼幣走 from_coins，其餘走背包 / 公會倉庫 */
  from_personal: number;
  from_guild: number;
  from_coins: number;
  created_at: Date;
}

/** WorldEventAnnouncements：(event_db_id, phase) unique，用來讓公告只發一次。 */
export interface WorldEventAnnouncement {
  event_db_id: string;
  phase: string;
  created_at: Date;
}

/** ServerFlags：(guildId, key) unique。旗標一旦寫入就永久生效，不會過期。 */
export interface ServerFlagDoc {
  guildId: string;
  key: string;
  value: boolean;
  unlocked_at?: Date;
}
