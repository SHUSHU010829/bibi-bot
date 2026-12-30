// 公會系統（features/guildClub/*）的 collection 文件型別。
// 命名混用 snake_case 與 camelCase 是照 DB 原樣：公會本體與 log 多為 snake_case，
// 成員 / 申請 / 邀請的 userId / guildId / createdAt 則是 camelCase。

/** 建築等級；舊公會的文件可能完全沒有 buildings 欄位或只有部分 kind。 */
export interface GuildClubBuildings {
  mine?: number;
  harbor?: number;
  training?: number;
  warehouse?: number;
  farm_kitchen?: number;
  blacksmith?: number;
}

/** guildClubService.buildingsOf() 的回傳：補滿 fallback 後的六種建築等級。 */
export type GuildClubBuildingLevels = Required<GuildClubBuildings>;

/**
 * 任務獎勵進金庫時建立的鎖定條目：累積額（treasury）立刻入帳供升級判定，
 * 可分配池（treasury_current）要等 unlocksAt 之後才由 settleLockedTreasury 釋放。
 */
export interface GuildClubLockedEntry {
  amount: number;
  unlocksAt: Date;
  source: string;
  period?: string;
  questIds?: string[];
}

/** 進行中的宴會；started_at / expires_at 是 epoch 毫秒（不是 Date）。 */
export interface GuildClubBanquet {
  menu_id: string;
  buffs: Array<{ type: string; value: number }>;
  started_at: number;
  expires_at: number;
  started_by_user_id: string;
}

/** 幹部在 /公會 設定面板改過的倉庫參數；沒設過的鍵不存在，讀取端 fallback 回 config。 */
export interface GuildClubWarehouseSettings {
  dailyMaxTimes?: number;
  feeRate?: number;
  tenureHours?: number;
  minContribution?: number;
  capacity?: Record<string, number>;
  perTakeMax?: Record<string, number>;
}

/** GuildsClub：公會本體。解散是軟刪除（disbanded_at 不為 null）。 */
export interface GuildClub {
  guild_club_id: string;
  guildId: string;
  name: string;
  leader_id: string;
  /** 歷史累積總額，只增不減，用來判定等級門檻 */
  treasury: number;
  /** 可分配池：解散時依此分錢，升級 / 建築 / 熔爐扣的也是這個 */
  treasury_current: number;
  /** 任務獎勵鎖定中的金額，解散前未解鎖就沒收 */
  treasury_locked?: number;
  locked_entries?: GuildClubLockedEntry[];
  level: number;
  max_members: number;
  description?: string | null;
  forge_level?: number;
  refinery_level?: number;
  buildings?: GuildClubBuildings;
  warehouse_settings?: GuildClubWarehouseSettings;
  active_banquet?: GuildClubBanquet | null;
  last_banquet_at?: Date | null;
  /** 公會商店本週已進貨的商品；week 不是本週就當作還沒進貨 */
  shop_stock?: { week: string; opened: string[] };
  chat_thread_id?: string | null;
  chat_thread_created_at?: Date;
  created_at: Date;
  disbanded_at: Date | null;
  updated_at: Date;
}

/** GuildShopPurchases：(userId, guildId, week) 唯一。跟著人走而不是公會，換公會不會重算上限。 */
export interface GuildShopPurchaseDoc {
  userId: string;
  guildId: string;
  week: string;
  bought: Record<string, number>;
  created_at: Date;
}

export type GuildClubRole = "leader" | "vice_leader" | "member";

/** GuildClubMembers：(userId, guildId) 唯一，所以一個玩家在一個伺服器只會有一個公會。 */
export interface GuildClubMember {
  guild_club_id: string;
  userId: string;
  guildId: string;
  role: GuildClubRole;
  joined_at: Date;
  /** 金幣捐獻累積 */
  total_donated: number;
  /** 倉庫存入的市價累積（倉庫提領門檻與 total_donated 相加計算） */
  warehouse_donated_value?: number;
}

/**
 * GuildClubLogs：金庫與人事異動流水帳。
 * 退會 / 被踢 / 解散的冷卻判定也是查這裡（source = left_club / kicked_from_club /
 * disbanded_as_leader），所以這個 collection 不能當成純顯示用的 log 清掉。
 */
export interface GuildClubLog {
  guild_club_id: string;
  /** 公會層級事件（分錢、任務獎勵）沒有對應使用者 */
  user_id: string | null;
  amount: number;
  source: string;
  meta?: Record<string, unknown>;
  createdAt: Date;
}

export type GuildClubApplicationStatus =
  | "pending"
  | "approved"
  | "rejected";

/** GuildClubApplications：玩家 → 公會的入會申請。 */
export interface GuildClubApplication {
  application_id: string;
  guild_club_id: string;
  guildId: string;
  applicant_id: string;
  message: string | null;
  status: GuildClubApplicationStatus;
  expiresAt: Date;
  createdAt: Date;
  respondedAt: Date | null;
  responded_by: string | null;
}

export type GuildClubInvitationStatus = "pending" | "accepted" | "declined";

/** GuildClubInvitations：幹部 → 玩家的邀請。 */
export interface GuildClubInvitation {
  invitation_id: string;
  guild_club_id: string;
  guildId: string;
  invitee_id: string;
  inviter_id: string;
  status: GuildClubInvitationStatus;
  expiresAt: Date;
  createdAt: Date;
  respondedAt: Date | null;
}

/** GuildClubQuestClaims：(guild_club_id, questId, period) 唯一，重複領取靠 11000 擋。 */
export interface GuildClubQuestClaim {
  guild_club_id: string;
  questId: string;
  /** ISO 週代號，例如 2026-W52 */
  period: string;
  claimedAt: Date;
  amount: number;
}

/** GuildClubContributions：BOSS 戰貢獻度，weekKey 跨週時由 addContribution 歸零 weekly。 */
export interface GuildClubContribution {
  userId: string;
  guildId: string;
  guild_club_id: string;
  totalContribution: number;
  weeklyContribution: number;
  weekKey: string;
  lastBossAt: Date;
  updatedAt: Date;
}

/** 剛存入、還在保護期內的批次：到期後由 sweepProtection 併進 available_qty。 */
export interface GuildWarehousePending {
  qty: number;
  available_at: Date;
  depositor_id: string;
}

/**
 * GuildClubWarehouse：(guild_club_id, item_id) 一列。
 * qty 是總量，available_qty 是扣掉保護期與寄賣託管後「現在能動」的量。
 */
export interface GuildWarehouseRow {
  guild_club_id: string;
  item_id: string;
  qty: number;
  available_qty: number;
  pending?: GuildWarehousePending[];
  updated_at?: Date;
}

/** GuildClubWarehouseDaily：(user_id, guildId, day_key) 一列，day_key 為 UTC+8 的日期。 */
export interface GuildWarehouseDaily {
  user_id: string;
  guildId: string;
  day_key: string;
  guild_club_id: string | null;
  items_taken?: string[];
  times_used?: number;
  updated_at?: Date;
}

export type GuildWarehouseAction =
  | "deposit"
  | "withdraw"
  | "building_upgrade"
  | "banquet"
  | "forge_consume"
  | "forge_produce"
  | "consign_listed"
  | "consign_sold"
  | "consign_returned";

/** GuildClubWarehouseLogs：倉庫進出流水帳；提領 24 小時自存鎖也是查這裡。 */
export interface GuildWarehouseLog {
  guild_club_id: string;
  user_id: string;
  action: GuildWarehouseAction;
  item_id: string;
  qty: number;
  fee: number;
  market_value: number;
  /** 寄賣相關的 action 才有 */
  listing_id?: string;
  price?: number;
  created_at: Date;
}
