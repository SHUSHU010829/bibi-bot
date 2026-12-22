// 投票提案（features/voting/* 與 features/ticket/handlers/*）的 collection 文件型別。
// 欄位是拿 ticket/handlers/proposal.ts 與 vote.ts 的 insertOne、finalizeProposal 的 $set
// 逐一對過寫的。

export type VotingProposalStatus = "VOTING" | "PASSED" | "FAILED" | "CANCELLED";

/** calculateVoteResult 的結果，結算時整包存進 finalResult */
export interface VoteResult {
  passed: boolean;
  reason: string;
  /** 按鈕 id → 票數 */
  voteCounts: Record<string, number>;
  totalScore: number;
  totalVotes: number;
}

/** VotingProposals：一個提案一筆，投票紀錄直接存在 votes 裡（button id → userId[]）。 */
export interface VotingProposalDoc {
  voteId: string;
  guildId: string;
  proposerId: string;
  /** config/voting.json 的 templates key */
  templateKey: string;
  status: VotingProposalStatus;
  /** 投票頻道的訊息 */
  messageId: string;
  channelId: string;
  /** 發起投票的票務頻道；/投票 直接發起時寫入 null */
  ticketChannelId?: string | null;
  title?: string;
  gameName?: string;
  /** /投票 沒填說明時寫入 null */
  customDescription?: string | null;
  votes: Record<string, string[]>;
  showVoters?: boolean;
  /** 小時 */
  duration: number;
  createdAt: Date;
  expiresAt: Date;
  finalizedAt?: Date;
  finalResult?: VoteResult;
  /** 管理員提早結束 */
  endedEarly?: boolean;
  endedBy?: string;
  cancelledAt?: Date;
  cancelledBy?: string;
}
