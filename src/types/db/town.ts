/** TownProfiles：逼逼鎮新版玩法的玩家狀態。唯一鍵是 (userId, guildId)。
 *  只存來源狀態；行動力上限與身分組加成一律讀取時換算（見 features/town）。 */
export interface TownProfileDoc {
  userId: string;
  guildId: string;
  /** 上次結算時的行動力。自然回復在讀取時補算。 */
  ap: number;
  /** 自然回復的起算點，epoch ms */
  ap_updated_at: number;
  /** 最後一次發放額外行動力的日期（yyyy-MM-dd） */
  ap_bonus_date: string | null;
  /** 當天已發放的額外行動力，白天才拿到身分時只補差額 */
  ap_bonus_granted: number;
  /** 樂觀鎖版本號 */
  rev: number;
  supply_count: number;
  supply_used_date: string | null;
  supply_used_count: number;
  createdAt?: Date;
  updatedAt?: Date;
}
