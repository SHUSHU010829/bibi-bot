// 魔王討伐系統的四個 collection。
//
// 欄位名一律照 DB 原樣（這四個都是 snake_case，少數 updatedAt / settledAt 例外），
// 絕不在型別層做 camelCase 映射：$set 的 key 必須字面對應 DB。
//
// 設計上是「存來源不存結果」（CLAUDE.md 的加成規則）：doc 只存 active_skills /
// bars_broken / player_fx 這類來源狀態，減傷倍率、反擊加成、號角次數一律由
// bossSkills / bossBars 在讀取當下換算，所以這裡不會有算好的倍率欄位。

/** 魔王在場上的階段（config: boss.phases） */
export type BossPhase = "normal" | "broken" | "enraged";

/** 一場魔王戰的狀態 */
/** aborted 是 /clearboss 清場寫的狀態（不結算、不發獎） */
export type BossStatus = "active" | "defeated" | "expired" | "aborted";

/** 魔王從哪來：週六固定場 / 社群召喚 / 管理員手動 */
export type BossSpawnSource = "scheduled" | "summon" | "manual";

/** doc 上一條生效中的技能 / debuff（存來源：施放時間與到期時間） */
export interface BossActiveSkill {
  key: string;
  started_at: number;
  expires_at: number;
  /** 施放當下的 hits_taken，用來算「合力打碎」還差幾刀 */
  hits_at_cast: number;
}

/** doc 上一名玩家身上生效中的個人事件效果 */
export interface BossPlayerFx {
  key: string;
  started_at: number;
  expires_at: number;
}

/** 連擊狀態（combo） */
export interface BossCombo {
  count: number;
  last_user: string | null;
  last_ts: number;
  same_user_streak: number;
  active_until: number;
  combo_mvp: string | null;
}

/** 出場時的血量縮放依據（顯示在戰況面板的 -# 小字，純紀錄） */
export interface BossScaling {
  [key: string]: unknown;
}

/** BossEvents：一場魔王戰一筆。TTL 30 天（錨在 started_at）。 */
/** 戰鬥中隨機滾出來的寶箱。claimed_by 填 "__expired__" 代表沒人搶到就過期了。 */
export interface BossTreasure {
  id: string;
  tier: string;
  is_mimic: boolean;
  spawned_at: number;
  expires_at: number;
  claimed_by: string | null;
  message_id: string | null;
  claimed_at?: number;
  /** 搶到的人選擇賭一把時的押注狀態 */
  pending_gamble?: {
    userId: string;
    username?: string;
    coins: number;
    deadline: number;
    resolved: boolean;
  } | null;
}

export interface BossEventDoc {
  boss_id: string;
  guild_id: string;
  name: string;
  emoji: string;
  max_hp: number;
  current_hp: number;
  phase: BossPhase;
  status: BossStatus;
  started_at: number;
  /** null = 無時限場（召喚場），待到被擊殺為止 */
  ends_at: number | null;
  online_count: number | null;
  participant_basis: number | null;
  last_hit_at: number;
  spawn_source: BossSpawnSource;
  scaling: BossScaling | null;
  /** 這場實際血量 ÷ 預估全場輸出，難度自適應的回饋值 */
  hp_ratio: number | null;

  // 技能 / 決戰階段 / 脫戰回血
  active_skills: BossActiveSkill[];
  next_skill_at: number | null;
  /** 已公告過的決戰階段（去重用，值是該階段的 remainingMinutes） */
  final_stand_stage?: number;
  idle_regen_count?: number;

  // 分段血條
  bars_total: number;
  bars_broken: number;
  last_bar_break_at?: number;
  /** 血條序號（0 起算）→ userId → 該條血的傷害 */
  bar_damage: Record<string, Record<string, number>>;
  bar_coins_by_user: Record<string, number>;
  bar_rare_by_user: Record<string, number>;

  // 戰鬥紀錄
  killer_user_id: string | null;
  first_striker: string | null;
  hits_taken: number;
  damage_by_user: Record<string, number>;
  combo: BossCombo;
  attack_counts: Record<string, number>;
  charge_counts: Record<string, number>;

  // 玩家個人事件 / 討伐道具（整份 doc 失效即自動清掉，不寫進 profile）
  player_fx?: Record<string, BossPlayerFx[]>;
  event_cd?: Record<string, number>;
  /** userId → 道具 key → 本場已使用次數 */
  item_uses?: Record<string, Record<string, number>>;
  /** 本場已投入封魔彈藥的人（單場限用 1 個，用「欄位不存在」當原子條件） */
  ammo_users?: Record<string, boolean>;
  /** 場上正在出現的寶箱（搶到 / 過期都是改寫 claimed_by，同時只會有一個） */
  active_treasure?: BossTreasure | null;

  /** 被打死的時刻（只有 status = defeated 才有） */
  killed_at?: number;

  // 結算（settleBoss 原子搶結算權時寫 settled_at）
  settled_at?: number;
  total_damage?: number;
  participant_count?: number;
  effort_ratio?: number | null;
  /** 討伐評價的 key（config: boss.grades[].key），沒有符合的檔就是 null */
  grade?: string | null;
  /** 打爆了幾成血條（擊殺 = 1）。難度自適應用它回推「打不動的極限」 */
  clear_ratio?: number;

  updatedAt?: Date;
}

/** BossDamageLogs：逐刀紀錄。TTL 由 connectDb 設。 */
export interface BossDamageLogDoc {
  boss_id: string;
  guild_id: string;
  user_id: string;
  username?: string;
  damage: number;
  is_counter: boolean;
  combo_active?: boolean;
  phase?: BossPhase;
  /** 這一刀是用討伐道具打的（值是道具 key），一般出刀沒有這個欄位 */
  via_item?: string;
  ts: number;
}

/**
 * BossPlayerStats：每場結算時，每位參戰者一筆，另加一筆 user_id = null 的場次摘要列。
 * 下一場的血量就是用這份資料預估「會來的人大概打得出多少」。保留 180 天（TTL 錨在 settledAt）。
 *
 * 參戰者列與摘要列的欄位不同（damage / hits 只有前者，participants / total_damage 只有後者），
 * 但 forecast() 與 recentFights() 都是一次掃全部再依 user_id 分流，拆成聯集只會讓每個
 * 查詢都得先 narrow。所以一律選填，由 user_id 是不是 null 決定哪些欄位會在。
 */
export interface BossPlayerStatDoc {
  guild_id: string;
  boss_id: string;
  /** null = 這一筆是場次摘要列 */
  user_id: string | null;
  spawn_source: BossSpawnSource;
  max_hp: number;
  bars_total: number;
  bars_broken: number;
  killed: boolean;
  attack_limit: number;
  fight_started_at: number;
  settledAt: Date;

  // 以下只有參戰者列才有
  username?: string;
  damage?: number;
  item_damage?: number;
  hits?: number;
  counters?: number;
  /** damage 再加上「沒砍出去的刀數 × 本場每刀平均」，算法見 bossPlayerStats.potentialDamage */
  capacity_damage?: number;

  // 以下只有場次摘要列（user_id = null）才有
  participants?: number;
  total_damage?: number;
  hp_ratio?: number | null;
  effort_ratio?: number | null;
}

/** BossSummonState：每個 guild 一筆的召喚能量帳 */
export interface BossPendingSpawn {
  spawn_at: number;
  /** 出沒前幾分鐘的預告時刻；沒有就直接用 spawn_at */
  notice_at?: number;
  /** 預告是否已發出（原子條件用，所以一定會被寫入） */
  notified?: boolean;
  /** 召出這一場的貢獻人數，登場公告要寫 */
  contributor_count?: number;
}

export interface BossSummonStateDoc {
  guild_id: string;
  /** contributors 的換算結果，不是獨立的帳（見 bossSummon 檔頭） */
  energy: number;
  contributors: Record<string, number>;
  mini_boss_contributors?: Record<string, number>;
  clear_counts?: Record<string, number>;
  summoned_count?: number;
  week_key?: string | null;
  /** 上一隻魔王結束的時刻（防連續出場冷卻用） */
  last_boss_ended_at?: number;
  /** 已預約、還沒登場的那隻魔王 */
  pending_spawn?: BossPendingSpawn | null;
  updated_at?: Date;
}
