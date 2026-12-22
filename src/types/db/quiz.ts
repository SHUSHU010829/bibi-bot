import type { ObjectId } from "mongodb";

/** quiz：主持人先公布正解；prediction：鎖答後才由主持人設定正解。 */
export type QuizKind = "quiz" | "prediction";
/** split：答對者平分；solo：首位答對者獨得。 */
export type QuizMode = "split" | "solo";
export type QuizStatus = "ACTIVE" | "LOCKED" | "SETTLED" | "CANCELLED";

export interface QuizOption {
  key: string;
  text: string;
}

export interface QuizAnswer {
  key: string;
  ts: Date;
  username?: string;
}

export interface QuizWinner {
  userId: string;
  prize: number;
}

/** QuizGames：quizId 唯一。答案存成 userId → 作答，方便「只能答一次」的 $set 判斷。 */
export interface QuizGameDoc {
  _id?: ObjectId;
  quizId: string;
  kind: QuizKind;
  mode: QuizMode;
  guildId: string;
  channelId: string;
  messageId: string | null;
  hostId: string;
  hostName: string;
  question: string;
  options: QuizOption[];
  /** prediction 在鎖答前是 null。 */
  correctKey: string | null;
  prizePool: number;
  /** 沒有設定時限時是 null。 */
  endsAt: Date | null;
  status: QuizStatus;
  answers: Record<string, QuizAnswer>;
  createdAt: Date;
  updatedAt: Date;

  lockedAt?: Date;
  lockReason?: string;
  settledAt?: Date;
  settleReason?: string;
  winners?: QuizWinner[];
  perWinnerPrize?: number;
  totalPaid?: number;
  soloWinnerId?: string;
  /** 未發完退回主持人的部分（扣防洗錢手續費後）。 */
  refundFee?: number;
  refundNet?: number;
  refundFeeRate?: number;
  cancelledAt?: Date;
  cancelledBy?: string;
}
