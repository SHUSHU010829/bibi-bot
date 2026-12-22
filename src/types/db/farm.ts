// 農場（features/farm/*）的 collection 文件型別。
// 欄位是拿 farmService 的 plantCrop / plantAllCrops $set、fertilize 的 $push、
// markRaid、defendRaid 與 farmView 的讀取端逐一對過寫的。

/**
 * growing → ready → rotted（未收成而老化）
 * growing / ready → raided（怪物偷襲，防禦勝回 pre_status、敗則作物毀）
 * empty 只出現在 getPlots 補出來的「沒有文件的空地塊」，DB 裡不會存這個值。
 */
export type FarmPlotStatus = "empty" | "growing" | "ready" | "rotted" | "raided";

/** 進行中的怪物偷襲。時間是 epoch 毫秒（不是 Date）。 */
export interface FarmRaid {
  active: boolean;
  monsterName: string;
  monsterEmoji: string;
  monsterHp: number;
  expires_at: number;
  /** 防禦成功後要恢復成哪個狀態 */
  pre_status: "growing" | "ready";
}

/**
 * FarmPlots：(userId, guildId, plotIndex) 唯一。
 * planted_at / ready_at / expires_at / raid_at 都是 epoch 毫秒，只有 updatedAt 是 Date。
 */
export interface FarmPlotDoc {
  userId: string;
  guildId: string;
  plotIndex: number;
  /** config.farming.crops 的 key；空地塊為 null */
  crop: string | null;
  planted_at?: number;
  ready_at?: number;
  expires_at?: number;
  /** 已施用的肥料 key，同一種可重複出現 */
  fertilizers?: string[];
  /** 公會農膳坊在種植當下套用的成長時間減免（毫秒） */
  growth_reduction_ms?: number;
  /** 施肥累積的收成加成，屬於這塊地自身的狀態（不是玩家當前 buff） */
  yield_bonus_pct?: number;
  status: FarmPlotStatus;
  raid?: FarmRaid | null;
  /** 種植時一次擲骰排定的偷襲時間；沒中或已兌現為 null */
  raid_at?: number | null;
  updatedAt?: Date;
}
