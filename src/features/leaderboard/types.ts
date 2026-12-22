// /排行榜 的共用型別：所有 fetcher 回傳同一個形狀，由 render 用同一套樣板呈現。

import type { Guild, GuildMember, APIInteractionGuildMember } from "discord.js";

/** 一般榜的單列：mention 交給 render 做 plainify，detail 已經是排好的 Markdown。 */
export interface LeaderboardRow {
  /** 排行主體的 id（使用者或頻道），用來判斷「自己在不在 top 10」。 */
  id?: string;
  mention: string;
  detail: string;
}

/** 複合榜（週報）的單列：medal 由資料層給，render 不再自己編號。 */
export interface LeaderboardSectionRow extends Omit<LeaderboardRow, "id"> {
  medal?: string;
}

export interface LeaderboardSection {
  title: string;
  rows: LeaderboardSectionRow[];
  emptyHint?: string;
}

/**
 * fetcher 的回傳。三種互斥的呈現方式：
 *   - disabled：系統沒開，整個榜換成一句說明
 *   - sections：複合榜（週報）
 *   - rows：一般榜
 * myRank / myDetail 兩者同進同出，render 兩個都有才畫「你的排名」。
 */
export interface LeaderboardResult {
  rows?: LeaderboardRow[];
  sections?: LeaderboardSection[];
  total?: number;
  disabled?: string;
  emptyHint?: string;
  footer?: string;
  myRank?: number | null;
  myDetail?: string | null;
}

/** fetcher 拿得到的呼叫端資訊。viewerMember 只用來算個人 XP 倍率。 */
export interface LeaderboardCtx {
  guild: Guild | null;
  guildId: string;
  viewerId: string;
  viewerMember: GuildMember | APIInteractionGuildMember | null;
  period: string;
}

export type LeaderboardFetcher = (
  client: import("discord.js").Client,
  ctx: LeaderboardCtx,
) => Promise<LeaderboardResult>;
