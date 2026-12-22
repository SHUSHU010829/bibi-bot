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
  payload: { options?: Record<string, string | number | boolean> };
  updatedAt: Date;
}
