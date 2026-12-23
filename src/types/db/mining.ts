/** 挖礦相關的 collection document（MiningProfile 另見 ./miningProfile） */

/**
 * MineLogs：每次挖礦掉落一筆，供週排行 / 鑽石播報 / 任務回填聚合。
 * 有 90 天 TTL（connectDb 的 mine_logs_ttl_90d），所以 period=all 也只看得到近 90 天。
 */
export interface MineLog {
  user_id: string;
  guild_id: string;
  ore: string;
  qty: number;
  ts: Date;
  /** 只有非 /挖礦 來源（賭石 / 地下城 / 奇遇）的補寫會帶，見 diamondAnnouncer */
  source?: string;
}

/**
 * DuelGames：決鬥對局。pending → resolving → completed / declined / expired。
 * 結算欄位（winner_id 之後那組）只有 completed 的文件才有。
 */
export interface DuelGame {
  duel_id: string;
  guild_id: string;
  channel_id: string;
  /** 對戰訊息，/對戰 發出公告後才補上。 */
  message_id?: string;
  challenger_id: string;
  challenger_name: string;
  opponent_id: string;
  opponent_name: string;
  bet: number;
  status: "pending" | "resolving" | "completed" | "declined" | "expired";
  created_at: Date;
  expires_at: Date;
  updated_at?: Date;
  winner_id?: string;
  loser_id?: string;
  hp_challenger?: number;
  hp_opponent?: number;
  battle_rounds?: number;
  pot?: number;
  rake?: number;
  completed_at?: Date;
  declined_by?: string;
}

/**
 * DungeonRuns：每場地下城戰鬥一筆。有 30 天 TTL（connectDb 的 dungeon_runs_ttl_30d），
 * 但 is_milestone（mini-BOSS 紀念紀錄）不走 TTL。
 * started_at / ended_at 一定要存 BSON Date——存 number 會讓 TTL 索引靜默失效。
 */
export interface DungeonRun {
  run_id: string;
  user_id: string;
  guild_id: string;
  theme: string;
  floor: number;
  monster_id?: string;
  monster_name?: string;
  monster_emoji?: string;
  result: string;
  battle_log: unknown[];
  damage_dealt: number;
  damage_taken: number;
  stamina_cost: number;
  pet_id: string | null;
  is_milestone: boolean;
  rewards: Record<string, unknown>;
  started_at: Date;
  ended_at: Date;
}
