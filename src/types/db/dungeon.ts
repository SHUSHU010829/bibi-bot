// SwordBreaks：傳說級以上的劍每斷一次寫一筆，是斷劍王週榜的資料源。
// TTL 由 connectDb 依 dungeon.swordBreaker.breakLogTtlDays 設（預設 120 天）。
//
// 欄位名照 DB 原樣（此 collection 為 snake_case）。

export interface SwordBreakDoc {
  user_id: string;
  guild_id: string;
  /** config dungeon.weapons 的 key，例：legendary_sword / magic_sword */
  weapon: string;
  broken_at: Date;
}
