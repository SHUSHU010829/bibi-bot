// config/voting.json 的 templates[]。JSON 推論出來每個 template 的 passCondition
// 各自是不同的字面值型別，所以在這裡宣告一次實際形狀，讀取端共用。

export interface VoteButtonDef {
  id: string;
  label: string;
  emoji: string;
  /** discord.js 的 ButtonStyle 名稱 */
  style: string;
  /** weighted 類型用來算總分；最高權重的那顆視為「高意願」 */
  weight: number;
}

/**
 * 四種通過條件。欄位依 type 而異，所以寫成判別聯集，
 * calculateVoteResult 的 switch 才窄得掉。
 */
export type VotePassCondition =
  | { type: "weighted"; minTotalScore: number; minHighInterest: number }
  | { type: "reverse"; maxStillActive: number }
  | { type: "majority"; minTotalVotes: number; requireApproveMore?: boolean }
  | { type: "simple"; minSupport: number };

export interface VoteTemplate {
  name: string;
  emoji: string;
  description: string;
  buttons: VoteButtonDef[];
  passCondition: VotePassCondition;
}
