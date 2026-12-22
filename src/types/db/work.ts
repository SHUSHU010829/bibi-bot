/** WorkProfiles：打工的累計次數與冷卻。唯一鍵是 (userId, guildId)。
 *  注意累計次數存在這張表，不在 MiningProfiles（publicProfileApi 曾經讀錯表，見 §10）。 */
export interface WorkProfileDoc {
  userId: string;
  guildId: string;
  /** 累計打工次數，決定報酬區間（features/work/workService 的 resolveWorkLevel） */
  work_count_total?: number;
  /** 冷卻結束時間，epoch ms */
  work_cooldown_at?: number;
  createdAt?: Date;
  updatedAt?: Date;
}
