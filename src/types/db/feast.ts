export interface FeastSponsor {
  userId: string;
  amount: number;
}

export interface FeastSeat {
  userId: string;
  username?: string;
  /** 台北日期，算每日入座次數用 */
  day: string;
}

/** Feasts：我請客的一桌。TTL 90 天。 */
export interface FeastDoc {
  feast_id: string;
  guildId: string;
  channelId: string;
  /** 公告發出後才有 */
  messageId?: string;
  tier: string;
  table_name: string | null;
  /** 第一位是開席的人，後面是加菜的人 */
  sponsors: FeastSponsor[];
  seats: FeastSeat[];
  /** 菜色 id → 已經拿到的人 */
  served: Record<string, string[]>;
  /** 已經在頻道公告過的菜色，同時入座也只喊一次 */
  announced?: string[];
  /** 正在加菜的人；付款途中重啟時靠它退款 */
  upgrading?: { userId: string; amount: number; tier: string; key: string; at: Date };
  /** opening = 還在付款或貼公告，沒人能入座 */
  status: "opening" | "open" | "closed";
  created_at: Date;
  closes_at: Date;
}

/** FeastSlots：(guildId, tier) 唯一，next_at 之前同一檔不能再開。 */
export interface FeastSlotDoc {
  guildId: string;
  tier: string;
  next_at: Date;
}
