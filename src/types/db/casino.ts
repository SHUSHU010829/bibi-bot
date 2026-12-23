// 賭場各遊戲的 collection document 型別。
//
// 欄位名一律照 DB 原樣（camelCase 的 userId/guildId/createdAt 與各遊戲自己的業務欄位），
// 絕不在型別層做映射：$set 的 key 必須字面對應 DB。
//
// 每款遊戲一個 collection，牌局 doc = 引擎純 state + Discord 綁定欄位
// （gameId / channelId / messageId），所以這裡用 `引擎 state & 綁定欄位` 組出來，
// 不複製一份引擎欄位（複製的那一份一定會跟引擎各自漂移）。

import type { BlackjackState } from "../../features/casino/blackjack/engine";
import type {
  CasinoHoldemOpen,
  CasinoHoldemSettled,
} from "../../features/casino/casinoHoldem/engine";
import type { DragonGateState } from "../../features/casino/dragonGate/engine";
import type { MinesState } from "../../features/casino/mines/engine";
import type { TowerState } from "../../features/casino/tower/engine";
import type { HiloState } from "../../features/casino/hilo/engine";
import type { ScratchState } from "../../features/casino/scratch/engine";
import type { KenoState } from "../../features/casino/keno/engine";
import type { CrashDocState } from "../../features/casino/crash/engine";
import type { RouletteModeKey } from "../../features/casino/russianRoulette/engine";

/** 牌局 doc 共有的 Discord / 生命週期綁定欄位 */
export interface CasinoGameBase {
  gameId: string;
  userId: string;
  guildId: string;
  username: string;
  createdAt: Date;
  updatedAt: Date;
  /** 閒置清理的基準時間；cron 掃 status=playing 且已過期的局 */
  expiresAt: Date;
}

/**
 * BlackjackGames。
 *
 * - `status` 比引擎多兩個值：cron 退款後標 `abandoned`。
 * - 起手就 settled 的局不存 deck / playerHand / dealerHand / hands（省 storage），
 *   所以那四個欄位在 doc 上是選填。
 * - `result` 在 cron 退款時會被寫成 `"refunded"`，不是引擎的 HandResult。
 */
export type BlackjackGameDoc = CasinoGameBase &
  Omit<
    BlackjackState,
    "status" | "deck" | "playerHand" | "dealerHand" | "hands" | "result"
  > &
  Partial<Pick<BlackjackState, "deck" | "playerHand" | "dealerHand" | "hands">> & {
    status: BlackjackState["status"] | "abandoned";
    result: BlackjackState["result"] | "refunded";
  };

/**
 * CasinoHoldemGames。
 *
 * 寫成聯集而不是 `Omit<聯集, "status">`：對聯集做 Omit 會塌成共通欄位，
 * `result` 就不再是判別子，renderer 判 `result === "fold"` 也就窄不掉莊家分數欄位。
 *
 * 閒置清理（casinoHoldemCleanupScheduler）會把還卡在底注階段的局標成
 * `status: "abandoned"` + `result: "abandoned_refund"`，所以多一支 abandoned。
 */
export type CasinoHoldemGameDoc = CasinoGameBase &
  (
    | CasinoHoldemOpen
    | CasinoHoldemSettled
    | (Omit<CasinoHoldemOpen, "status"> & {
        status: "abandoned";
        result: "abandoned_refund";
        payout: number;
      })
  );

/**
 * CasinoLastBets：每位玩家在每款遊戲的「上一注」，給「再來一局」按鈕重播。
 *
 * payload.options 的 key 是 slash command 的中文參數名（如 `下注`），
 * handleCasinoReplayButton 會把它合成回 `interaction.options` 再呼叫原指令。
 */
export interface CasinoLastBetDoc {
  userId: string;
  guildId: string;
  game: string;
  /**
   * options 的值可以是 null：crash 的「自動收手」沒填時就是 null，
   * handleCasinoReplayButton 的假 options 也把缺值一律回 null。
   */
  payload: { options?: Record<string, string | number | boolean | null> };
  updatedAt: Date;
}

/**
 * PokerGames（多人共桌的德州撲克）。
 *
 * 和其他賭場遊戲不同，這個 doc 不是「引擎 state ＋ 綁定欄位」而已：牌桌本身有
 * 生命週期（waiting → playing → settled → 下一局 / closed），所以桌的設定
 * （盲注、進桌費、人數上限）與引擎每局會覆寫的欄位放在同一份 doc 裡。
 *
 * 籌碼存在 `players[i].chips`（桌上籌碼），只有開桌 / 進桌 / 退桌時才跟 userCoins 對接。
 */
export interface PokerGameDoc {
  gameId: string;
  guildId: string;
  /** 開桌指令所在的文字頻道 */
  parentChannelId: string;
  /** 牌桌執行緒；channelId 與 threadId 目前一律相同 */
  channelId: string;
  threadId: string;
  /** 桌面訊息；開桌流程會先建 doc 再回填 */
  messageId: string | null;
  creatorId: string;
  status: "waiting" | "playing" | "settled" | "closed";
  phase: PokerPhase | null;
  bigBlind: number;
  smallBlind: number;
  /** 進桌費 = 大盲 × buyInMultiplier */
  buyIn: number;
  minPlayers: number;
  maxPlayers: number;
  handNumber: number;
  /** 座位序號；-1 = 尚未指定 */
  buttonIdx: number;
  sbIdx: number;
  bbIdx: number;
  toActIdx: number;
  currentBet: number;
  minRaise: number;
  lastAggressorIdx: number;
  /** 即時顯示用；真正的底池一律由 sum(totalBet) 算出來 */
  pot: number;
  deck: string[];
  community: string[];
  players: PokerPlayer[];
  settle: PokerSettle | null;
  /** 現在這一手的行動倒數；沒人需要行動時為 null */
  actionDeadline?: Date | null;
  /** 快到期的提醒只發一次 */
  actionWarningFired?: boolean;
  createdAt: Date;
  updatedAt: Date;
  expiresAt: Date;
}

export type PokerPhase = "preflop" | "flop" | "turn" | "river" | "showdown";

export interface PokerPlayer {
  userId: string;
  username: string;
  /** 桌上籌碼，不含已推進池裡的 totalBet */
  chips: number;
  /** 本輪已下注 */
  bet: number;
  /** 本局累計已下注，邊池就是照這個切層 */
  totalBet: number;
  hasActed: boolean;
  folded: boolean;
  allIn: boolean;
  busted: boolean;
  /** 按了離桌，下一局開始時才真的帶走 */
  leaving: boolean;
  holeCards: string[];
}

/** 一個（邊）池的派彩明細 */
export interface PokerPotWin {
  amount: number;
  splits: { userId: string; amount: number }[];
}

export interface PokerSettle {
  /** false = 其他人全棄牌，免攤牌 */
  showdown: boolean;
  community: string[];
  winners: PokerPotWin[];
  /** 免攤牌時 score 為 null */
  scores: { userId: string; score: number[] | null; holeCards: string[] }[];
}

/**
 * JackpotPool：每個 guild 一筆的拉霸累積彩池。
 * 目前只有拉霸在用，所以 `game` 固定是 "slot"（留著是為了之後別款遊戲也能累積）。
 */
export interface JackpotPoolDoc {
  guildId: string;
  game: "slot";
  /** 當前池量（含 seed） */
  amount: number;
  /** 爆池後重置回的底金 */
  seed: number;
  /** 已經播報過的里程碑金額，避免同一關播兩次 */
  announcedMilestones?: number[];
  /** 累計投入與累計派出，純統計 */
  totalContributed?: number;
  totalPaid?: number;
  bustCount?: number;
  lastBustAt?: Date;
  createdAt: Date;
  updatedAt?: Date;
}

/**
 * DragonGateGames（單人射龍門）。
 * 閒置清理會把還在等玩家決定的局標成 abandoned。
 */
export type DragonGateGameDoc = CasinoGameBase &
  Omit<DragonGateState, "status" | "result"> & {
    status: DragonGateState["status"] | "abandoned";
    /** cron 退款時會寫入 abandoned_* 之類的標記 */
    result: DragonGateState["result"] | string;
  };


/**
 * 閒置清理把還在進行中的局標掉時寫入的 result。
 * 爬到一半的（已翻過格 / 爬過層 / 連勝過）照當前倍率結算退款，一格都沒動的全額退。
 */
type AbandonResult = "abandoned_cashout" | "abandoned_refund";

/** MinesGames（踩地雷）。 */
export type MinesGameDoc = CasinoGameBase &
  Omit<MinesState, "status" | "result"> & {
    status: MinesState["status"] | "abandoned";
    result: MinesState["result"] | AbandonResult;
  };

/** TowerGames（爬塔）。 */
export type TowerGameDoc = CasinoGameBase &
  Omit<TowerState, "status" | "result"> & {
    status: TowerState["status"] | "abandoned";
    result: TowerState["result"] | AbandonResult;
  };

/** HiloGames（HI-LO 猜大小）。 */
export type HiloGameDoc = CasinoGameBase &
  Omit<HiloState, "status" | "result"> & {
    status: HiloState["status"] | "abandoned";
    result: HiloState["result"] | AbandonResult;
  };

/**
 * ScratchGames（刮刮樂）。
 *
 * 沒有 abandoned：閒置清理直接幫玩家刮完（status 仍是 settled、result 照輸贏寫），
 * 所以 status / result 跟引擎完全一致。
 * themeKey / themeName / themeEmoji 是指令層挑款式時寫上去的，不在引擎 state 裡。
 */
export type ScratchGameDoc = CasinoGameBase &
  ScratchState & {
    themeKey: string;
    themeName: string | null;
    themeEmoji: string | null;
  };

/** KenoGames（尋寶）。選號階段過期 → 全額退款。 */
export type KenoGameDoc = CasinoGameBase &
  Omit<KenoState, "status" | "result"> & {
    status: KenoState["status"] | "abandoned";
    result: KenoState["result"] | "abandoned_refund";
  };

/**
 * CrashGames（火箭）。
 *
 * 時間欄位在 DB 一律是 Date（引擎用 epoch ms，插入前轉過），所以用引擎的
 * `CrashDocState`（同一組欄位、時間收窄成 Date），讀取端仍走引擎的 `msOf()`。
 * `recovered` 是重啟補結算（crashCleanupScheduler）留下的標記。
 */
export type CrashGameDoc = CasinoGameBase &
  CrashDocState & {
    channelId: string;
    messageId?: string;
    recovered?: boolean;
  };


/** 紅包裡一位搶到的人 */
export interface RedPacketGrabber {
  userId: string;
  username: string;
  amount: number;
  at: Date;
}

/**
 * RedPacketGames（搶紅包）。
 *
 * 不吃 CasinoGameBase：紅包是「一人發、多人搶」，沒有單一 userId，
 * 發包人存在 hostUserId / hostUsername。
 *
 * `kind: "prank"` 是傻瓜紅包：shares 全是 0，顯示用的
 * displayAmount / displayCount 跟真正的 totalAmount 不一樣，
 * 要等到結算訊息才揭曉。
 */
export interface RedPacketGameDoc {
  gameId: string;
  guildId: string;
  channelId: string;
  /** 開包訊息送出後才回填 */
  messageId: string | null;
  hostUserId: string;
  hostUsername: string;
  kind: "normal" | "prank";
  mode: "lucky" | "even";
  title: string | null;
  /** 發包人實際付出的金額（傻瓜紅包 = 整人費） */
  totalAmount: number;
  totalCount: number;
  /** 顯示在訊息上的金額 / 包數（傻瓜紅包會跟實際不同） */
  displayAmount: number;
  displayCount: number;
  prankFee: number;
  /** 開包時就先算好的每包金額，搶的時候依序發，併發下不重算 */
  shares: number[];
  grabbers: RedPacketGrabber[];
  /** closing 是關閉流程搶到的中間狀態，確保退款只跑一次 */
  status: "open" | "closing" | "closed";
  refunded: number;
  closedReason?: string;
  createdAt: Date;
  updatedAt: Date;
  expiresAt: Date;
}


/** 俄羅斯輪盤牌桌上的一位玩家 */
export interface RussianRoulettePlayer {
  userId: string;
  username: string;
  ante: number;
}

/**
 * RussianRouletteGames（俄羅斯輪盤）。
 *
 * 不吃 CasinoGameBase：多人同桌，沒有單一 userId，開桌者在 hostUserId。
 * settling 是結算 / 退款流程搶到的中間狀態，確保只跑一次。
 * 結算欄位（loser* / pot / perWinner / payouts / rake）要等 finished 才寫進來。
 */
export interface RussianRouletteGameDoc {
  gameId: string;
  guildId: string;
  channelId: string;
  /** 牌桌訊息送出後才回填 */
  messageId: string | null;
  hostUserId: string;
  ante: number;
  mode: RouletteModeKey;
  maxPlayers: number;
  players: RussianRoulettePlayer[];
  status: "waiting" | "settling" | "finished" | "cancelled";
  createdAt: Date;
  updatedAt: Date;
  expiresAt: Date;
  cancelReason?: string;
  loserIndices?: number[];
  loserIds?: string[];
  bullets?: number;
  pot?: number;
  perWinner?: number;
  payouts?: { userId: string; amount: number }[];
  rake?: number;
}


/** 賓果大廳的獎項；null = 這張沒中 */
export type BingoHallPrize = "lines" | "jackpot" | null;

/**
 * BingoHallRounds（賓果大廳場次）。
 *
 * drawing 是排程搶到開球權的中間狀態，確保同一場只開一次。
 * 開球後才有的欄位（drawnBalls / settledAt / jackpotPoolOut / settleSummary）是選填。
 */
export interface BingoHallRoundDoc {
  roundId: string;
  roundNumber: number;
  status: "open" | "drawing" | "settled";
  /** 從上一場滾存進來的頭彩 */
  jackpotPoolIn: number;
  /** 本場賣卡收入 */
  pool: number;
  totalCards: number;
  scheduledAt: Date;
  createdAt: Date;
  updatedAt: Date;
  /** 購買訊息貼出後才回填 */
  messageId?: string;
  channelId?: string;
  drawnBalls?: number[];
  settledAt?: Date;
  /** 結算後滾到下一場的頭彩 */
  jackpotPoolOut?: number;
  settleSummary?: {
    rake: number;
    jackpotPaid: number;
    linesPaid: number;
    jackpotWinners: number;
    lineWinners: number;
  };
}

/** BingoHallCards（賓果大廳的每一張卡）。lines / prize / payout 開球後才寫入。 */
export interface BingoHallCardDoc {
  cardId: string;
  roundId: string;
  userId: string;
  guildId: string;
  username: string;
  /** card[row][col]，正中央是 0（FREE） */
  card: number[][];
  pricePaid: number;
  lines: number;
  prize: BingoHallPrize;
  payout: number;
  isFullHouse: boolean;
  createdAt: Date;
}


/** 賽馬的一筆下注（同一人可押多匹，多筆並存） */
export interface HorseRaceBet {
  userId: string;
  username: string;
  horseId: number;
  amount: number;
  at?: Date;
}

/** 賽馬結算後每一筆下注的結果 */
export interface HorseRaceSettle {
  userId: string;
  username: string;
  horseId: number;
  amount: number;
  payout: number;
  won: boolean;
}

/**
 * HorseRaceGames（賽馬大賽）。
 *
 * 不吃 CasinoGameBase：一人開盤、多人下注，開盤者在 hostUserId。
 * running 是 atomic 搶到開賽權的狀態（setTimeout 與 cron 可能同時觸發）；
 * abandoned 是動畫中途崩潰後由 cron 退款的局。
 * 開賽後才算出來的欄位（winnerId / rankings / finalPositions / settles）
 * 在售票期是 null。
 */
export interface HorseRaceGameDoc {
  gameId: string;
  guildId: string;
  channelId: string;
  /** 開盤訊息送出後才回填 */
  messageId: string | null;
  hostUserId: string;
  hostUsername: string;
  hostAvatarURL?: string;
  status: "betting" | "running" | "settled" | "cancelled" | "abandoned";
  bets: HorseRaceBet[];
  winnerId: number | null;
  /** 抵達終點的先後（贏家在 [0]） */
  rankings: number[] | null;
  finalPositions: number[] | null;
  settles: HorseRaceSettle[] | null;
  createdAt: Date;
  updatedAt: Date;
  expiresAt: Date;
  cancelReason?: string;
}


/**
 * 樂透獎項層級。6/49 用到 jackpot~fourth，小樂透只有 jackpot / second，
 * 威力彩雙區用到全部九個。
 */
export type LotteryPrizeTier =
  | "jackpot"
  | "second"
  | "third"
  | "fourth"
  | "fifth"
  | "sixth"
  | "seventh"
  | "eighth"
  | "ninth";

/**
 * LotteryTickets（樂透票券）。
 *
 * 同一期、同一人、同一組號碼（含 source / subscriptionId / wheelingId / pricePaid
 * 都相同）的票聚合成一筆 doc + quantity，再買一次只 $inc quantity。
 * comboKey 是號碼的純量化鍵（`1-2-3#特別號`），讓合併鍵全是純量欄位、可以走一般 index。
 * matched / prize / payoutAmount 要等開獎才寫入。
 */
export interface LotteryTicketDoc {
  ticketId: string;
  drawId: string;
  lotteryType: string;
  userId: string;
  guildId: string;
  username: string;
  numbers: number[];
  /** 第二區號碼；沒有第二區的玩法是 null */
  special: number | null;
  comboKey: string;
  quantity: number;
  pricePaid: number;
  /** purchase / subscription / wheeling 等買票來源 */
  source: string;
  subscriptionId: string | null;
  wheelingId: string | null;
  matched: number;
  /** 包牌建立的票券不帶這兩個欄位，開獎時才寫入 */
  specialMatched?: boolean;
  prize: LotteryPrizeTier | null;
  payoutAmount: number;
  bonusPayout?: number;
  /** 側獎命中旗標；開獎前沒有這個欄位 */
  bonusFlags?: LotteryBonusFlags;
  /** 開獎結果回寫的時間戳；有值就代表這張票已結算（即使全部落選） */
  settledAt?: Date;
  createdAt: Date;
  updatedAt?: Date;
}

/** 側獎（加碼球 / 連號）命中旗標 */
export interface LotteryBonusFlags {
  bonusBall: boolean;
  consecutive: boolean;
}

/** draw.payout 裡的單一獎項。ticketIds 只有彩池分配的獎項才有（固定獎額的不留樣本） */
export interface LotteryPrizeEntry {
  amount: number;
  winnerCount: number;
  perWinner: number;
  ticketIds?: string[];
}

/** draw.payout.bonus：側獎彙總。就地結算時加碼球號碼已遺失，記 null */
export interface LotteryBonusSummary {
  bonusBall: number | null;
  bonusBallPrize: number;
  consecutivePrize: number;
  consecutiveMinRun: number;
  bonusBallWinners: number;
  consecutiveWinners: number;
  totalBonusPaid: number;
}

/**
 * draw.payout。獎項層級依玩法而異（6/49 是 jackpot~fourth，威力彩到 ninth），
 * third / fourth 即使該玩法沒有也會補 null（開獎圖卡相容）。
 */
export type LotteryPayoutDoc = Partial<
  Record<LotteryPrizeTier, LotteryPrizeEntry | null>
> & {
  rolledOver: { amount: number; toDrawId: string | null };
  bonus: LotteryBonusSummary | null;
};

/** 期中提醒的排程項目 */
export interface LotteryReminderEntry {
  fireAt: Date;
  fired: boolean;
  firedAt: Date | null;
}

/**
 * LotteryDraws（樂透期數）。
 *
 * status：open（售票中）→ drawing（開獎流程進行中的鎖）→ settled（已結算）。
 * drawing 是中斷點：recoverStuckDraw 會把它退回 open 重抽，
 * settleStuckDrawInPlace 則在已派彩的情況下就地補結算。
 */
export interface LotteryDrawDoc {
  drawId: string;
  lotteryType: string;
  drawNumber: number;
  status: "open" | "drawing" | "settled";
  scheduledAt: Date;
  drawnAt: Date | null;
  winningNumbers: number[] | null;
  /** 第二區；pickCount 為 1 的玩法是單一數字，沒有第二區的玩法沒有這個欄位 */
  specialNumber?: number | number[] | null;
  /** 加碼球；沒開或無法還原時是 null */
  bonusBall?: number | null;
  pool: number;
  systemSeedAmount: number;
  rolledOverFrom: string | null;
  announcedMilestones: number[];
  scheduledReminders: LotteryReminderEntry[];
  payout: LotteryPayoutDoc | null;
  totalTickets: number;
  totalRevenue: number;
  /** 就地結算（不重抽、不重付）補標記的期 */
  reconciled?: boolean;
  createdAt: Date;
  updatedAt: Date;
}

/**
 * LotterySubscriptions（樂透訂閱）。每期開獎前 30 分鐘扣款買同一組號碼。
 * status：active → completed（期數用完）/ cancelled（連續扣款失敗或玩家關閉）。
 */
export interface LotterySubscriptionDoc {
  subscriptionId: string;
  userId: string;
  guildId: string;
  username: string;
  lotteryType: string;
  numbers: number[];
  ticketsPerDraw: number;
  totalDraws: number;
  drawsRemaining: number;
  status: "active" | "completed" | "cancelled";
  consecutiveFailures: number;
  nextDrawId: string | null;
  lastChargedDrawId: string | null;
  totalTicketsBought: number;
  totalSpent: number;
  totalWon: number;
  createdAt: Date;
  updatedAt: Date;
}

/** LotteryWheels（包牌）。一次包牌買下 baseNumbers 的所有組合，開獎後回填 totalWon / bestPrize。 */
export interface LotteryWheelDoc {
  wheelingId: string;
  drawId: string;
  lotteryType: string;
  userId: string;
  guildId: string;
  username: string;
  baseNumbers: number[];
  combinationCount: number;
  pricePaid: number;
  totalWon: number;
  bestPrize: LotteryPrizeTier | null;
  createdAt: Date;
}
