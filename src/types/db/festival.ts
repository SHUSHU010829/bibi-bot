import type { ObjectId } from "mongodb";

export type NianChoice = "attack" | "watch" | "repair";

export interface NianNightResult {
  participants: number;
  attackers: number;
  watchers: number;
  repairers: number;
  /** 打中的份數，依門 */
  hits: Record<string, number>;
  heldGates: string[];
  held: boolean;
  granaryAfter: number;
}

/** NianNights：(guildId, season, night) 唯一 */
export interface NianNightDoc {
  _id?: ObjectId;
  guildId: string;
  season: string;
  night: number;
  /** 門 → 牠怕的東西；平常只有一個門，最後一晚三個門都有 */
  answer: Record<string, string>;
  /** 門 → 血量。平常不能對玩家公開是哪個門，只能公開總和 */
  gateHp: Record<string, number>;
  /** 可以抽到的線索（含假線索），見 festival/nianRules */
  deck: string[];
  settled: boolean;
  settledAt?: Date;
  result?: NianNightResult;
  createdAt: Date;
}

/** NianActions：(guildId, season, night, userId) 唯一，按下參加才會有 */
export interface NianActionDoc {
  _id?: ObjectId;
  guildId: string;
  season: string;
  night: number;
  userId: string;
  clue: string;
  choice: NianChoice | null;
  aim: { gate: string; item: string } | null;
  /** 免費 1 份之外，花材料加的份數 */
  extra: number;
  /** 查驗過的線索與真偽，每晚一次 */
  checked: { statement: string; truth: boolean; materialKey: string } | null;
  sharedAt: Date | null;
  createdAt: Date;
  updatedAt: Date;
}

export type LanternStatus = "open" | "closed" | "removed";

/** LanternRiddles：(guildId, season, no) 唯一 */
export interface LanternRiddleDoc {
  _id?: ObjectId;
  guildId: string;
  season: string;
  no: number;
  /** null = 系統出題 */
  authorId: string | null;
  question: string;
  /** 顯示用的原始答案 */
  answers: string[];
  /** userId → 已經猜了幾次 */
  guesses: Record<string, number>;
  solvedBy: string[];
  reportedBy: string[];
  /** 管理員看過並恢復的，不再因為檢舉自動下架 */
  reviewed?: boolean;
  status: LanternStatus;
  messageId: string | null;
  opensAt: Date;
  closesAt: Date;
}
