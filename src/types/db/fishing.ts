/**
 * FishLogs：每釣到一條魚掉落一筆，供釣魚週排行 / 任務回填聚合。
 * 有 90 天 TTL（connectDb 的 fish_logs_ttl_90d），所以 period=all 也只看得到近 90 天。
 */
export interface FishLog {
  user_id: string;
  guild_id: string;
  fish: string;
  location: string;
  ts: Date;
}
