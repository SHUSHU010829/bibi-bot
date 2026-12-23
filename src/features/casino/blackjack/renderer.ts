// 把 game state 渲染成 Discord 訊息 payload。
// 給 /二十一點 開局時用，給 button handler 更新時也用同一份。

import {
  ActionRowBuilder,
  AttachmentBuilder,
  ButtonBuilder,
  ButtonStyle,
} from "discord.js";
import type { ObjectId } from "mongodb";

import { evaluateHand } from "./hand";
import {
  FIVE_CARD_THRESHOLD,
  type BlackjackHand,
  type HandResult,
} from "./engine";
import type { Card } from "./deck";
import { buildReplayRow } from "../replay";
import { buildCasinoEmbed, type CasinoOutcome } from "../casinoEmbed";
import type { BlackjackGameDoc } from "../../../types/db/casino";
import generateBlackjackCard = require("../../../utils/generateBlackjackCard");
import logger = require("../../../utils/logger");

/**
 * renderer 吃的是 mongo doc（引擎 state + gameId / userId 等綁定欄位）。
 *
 * doc 上的 playerHand / dealerHand 是選填（起手就 settled 的局不存牌面省 storage），
 * 但那種局沒有任何畫面要重畫：指令層畫的是記憶體裡的完整 doc，
 * handleBlackjackButton 則在 `status !== "playing"` 就先回「這局已結束」。
 * 所以 renderer 這一側把兩個欄位要求成必填，而不是在每個讀取點補 `?? []`。
 */
type BjDoc = BlackjackGameDoc & { _id?: ObjectId } & Required<
    Pick<BlackjackGameDoc, "playerHand" | "dealerHand">
  >;

/**
 * 顯示用的單手。沒有 hands 欄位的舊局（升級前開的）由 displayHands() 用
 * playerHand 當場合成一手。
 */
type DisplayHand = Pick<BlackjackHand, "cards" | "bet" | "doubled" | "payout"> & {
  result: HandResult | null;
};

// 多手 / 單手一致的顯示用牌組。單手局的 payout 就是整局的 payout。
function displayHands(state: BjDoc): DisplayHand[] {
  if (Array.isArray(state.hands) && state.hands.length > 0) return state.hands;
  return [
    {
      cards: state.playerHand,
      bet: state.bet,
      doubled: !!state.doubled,
      result: null,
      payout: state.payout,
    },
  ];
}

const SUIT_EMOJI: Record<string, string> = { S: "♠", H: "♥", D: "♦", C: "♣" };
const RANK_LABEL: Record<string, string> = {
  A: "A", T: "10", J: "J", Q: "Q", K: "K",
  2: "2", 3: "3", 4: "4", 5: "5", 6: "6", 7: "7", 8: "8", 9: "9",
};

export function formatCard(card: Card): string {
  return `${RANK_LABEL[card[0]]}${SUIT_EMOJI[card[1]]}`;
}

function renderHandLine(
  label: string,
  cards: Card[],
  total: number,
  isHidden: boolean
): string {
  if (isHidden) {
    // 莊家暗牌：只顯示第一張，第二張用問號蓋住
    return `${label}：[ ${formatCard(cards[0])} ] [ ?? ]　= ?`;
  }
  const parts = cards.map((c) => `[ ${formatCard(c)} ]`).join(" ");
  return `${label}：${parts}　= ${total}`;
}

export function buildButtons(
  state: BjDoc,
  balance: number
): ActionRowBuilder<ButtonBuilder> {
  const gameId = state.gameId;
  const isPlaying = state.status === "playing";
  const activeHand = state.hands?.[state.activeIndex];
  const canHitOrStand =
    isPlaying && !!activeHand && !activeHand.fromSplitAces;
  const canDouble =
    isPlaying &&
    !!activeHand &&
    activeHand.cards.length === 2 &&
    !activeHand.doubled &&
    !activeHand.fromSplitAces &&
    balance >= state.bet;
  const canSplitBtn =
    isPlaying &&
    !state.isSplit &&
    state.hands?.length === 1 &&
    activeHand?.cards.length === 2 &&
    canSplitFromCards(activeHand.cards) &&
    balance >= state.bet;

  return new ActionRowBuilder<ButtonBuilder>().addComponents(
    new ButtonBuilder()
      .setCustomId(`bj_hit_${gameId}`)
      .setLabel("要牌")
      .setEmoji("🃏")
      .setStyle(ButtonStyle.Primary)
      .setDisabled(!canHitOrStand),
    new ButtonBuilder()
      .setCustomId(`bj_stand_${gameId}`)
      .setLabel("停牌")
      .setEmoji("✋")
      .setStyle(ButtonStyle.Secondary)
      .setDisabled(!canHitOrStand),
    new ButtonBuilder()
      .setCustomId(`bj_double_${gameId}`)
      .setLabel("加倍")
      .setEmoji("💰")
      .setStyle(ButtonStyle.Success)
      .setDisabled(!canDouble),
    new ButtonBuilder()
      .setCustomId(`bj_split_${gameId}`)
      .setLabel("分牌")
      .setEmoji("✂️")
      .setStyle(ButtonStyle.Success)
      .setDisabled(!canSplitBtn)
  );
}

const RANK_VALUE: Record<string, number> = {
  A: 1, T: 10, J: 10, Q: 10, K: 10,
  2: 2, 3: 3, 4: 4, 5: 5, 6: 6, 7: 7, 8: 8, 9: 9,
};
function canSplitFromCards(cards: Card[] | undefined): boolean {
  if (!cards || cards.length !== 2) return false;
  return RANK_VALUE[cards[0][0]] === RANK_VALUE[cards[1][0]];
}

function totalStakeOf(state: BjDoc): number {
  if (Array.isArray(state.hands) && state.hands.length > 0) {
    return state.hands.reduce(
      (s, h) => s + h.bet * (h.doubled ? 2 : 1),
      0
    );
  }
  return state.bet * (state.doubled ? 2 : 1);
}

export function settleHeadline(state: BjDoc): string {
  const stake = totalStakeOf(state);
  switch (state.result) {
    case "blackjack":
      return `🎉 **BLACKJACK！** ＋${state.payout.toLocaleString()} credits`;
    case "fivecard":
      return `🏆 **過五關！** ＋${state.payout.toLocaleString()} credits`;
    case "dealerfivecard":
      return `🛡️ **莊家過五關** －${stake.toLocaleString()} credits，下次加油！`;
    case "win":
      return `✨ **你贏了！** ＋${state.payout.toLocaleString()} credits`;
    case "push":
      return `🤝 **平手** 退回 ${stake.toLocaleString()} credits`;
    case "lose":
      return `💸 **莊家贏了** －${stake.toLocaleString()} credits，下次加油！`;
    default:
      return "";
  }
}

// 依據 state 產生純文字訊息（M2 版）。M3 會額外生圖。
export function renderText(
  state: BjDoc,
  { username, balance }: { username?: string; balance?: number } = {}
): string {
  const isPlaying = state.status === "playing";
  const dealerEval = evaluateHand(state.dealerHand);
  const hands = displayHands(state);

  const dealerLine = renderHandLine(
    "莊家",
    state.dealerHand,
    dealerEval.total,
    isPlaying // 結算前都暗牌
  );

  const handle = username ? `@${username}` : "";
  const totalStake = totalStakeOf(state);
  const stakeLabel = state.isSplit
    ? `Bet: ${state.bet.toLocaleString()} ×2手 = **${totalStake.toLocaleString()}**`
    : (hands[0].doubled
        ? `Bet: ${state.bet.toLocaleString()} ×2 = **${totalStake.toLocaleString()}**`
        : `Bet: **${state.bet.toLocaleString()}**`);

  const lines = [
    `🃏 **BLACKJACK** ・ ${stakeLabel}${handle ? ` ・ ${handle}` : ""}`,
    "─────────────────────",
    dealerLine,
  ];

  hands.forEach((h, i) => {
    const ev = evaluateHand(h.cards);
    const label = state.isSplit ? `第 ${i + 1} 手` : "你的";
    const marker = isPlaying && i === state.activeIndex && state.isSplit ? " ▶" : "";
    lines.push(renderHandLine(label + marker, h.cards, ev.total, false));
    if (isPlaying && h.cards.length >= 3 && !ev.isBust) {
      const remain = FIVE_CARD_THRESHOLD - h.cards.length;
      if (remain > 0 && (!state.isSplit || i === state.activeIndex)) {
        lines.push(`🏆 再抽 ${remain} 張未爆牌即過五關（賠率 2:1）`);
      }
    }
  });

  if (!isPlaying) {
    lines.push("─────────────────────");
    if (state.isSplit) {
      hands.forEach((h, i) => {
        lines.push(`第 ${i + 1} 手：${perHandHeadline(h)}`);
      });
    }
    lines.push(settleHeadline(state));
    if (typeof balance === "number") {
      lines.push(`餘額：**${balance.toLocaleString()}** credits`);
    }
  }

  return lines.join("\n");
}

function perHandHeadline(hand: DisplayHand): string {
  const stake = hand.bet * (hand.doubled ? 2 : 1);
  switch (hand.result) {
    case "blackjack":
      return `BLACKJACK ＋${hand.payout.toLocaleString()}`;
    case "fivecard":
      return `過五關 ＋${hand.payout.toLocaleString()}`;
    case "dealerfivecard":
      return `莊家過五關 －${stake.toLocaleString()}`;
    case "win":
      return `贏 ＋${hand.payout.toLocaleString()}`;
    case "push":
      return `平手 退回 ${stake.toLocaleString()}`;
    case "lose":
    default:
      return `輸 －${stake.toLocaleString()}`;
  }
}

function buildSettleHeadlineLine(state: BjDoc): string | null {
  if (state.status !== "settled") return null;
  return settleHeadline(state);
}

// 結算時的輸贏判定：回傳顏色用的 outcome 與淨輸贏 net。
function settleOutcome(state: BjDoc): {
  outcome: CasinoOutcome;
  net: number | undefined;
} {
  if (state.status !== "settled") return { outcome: "neutral", net: undefined };
  const stake = totalStakeOf(state);
  const payout = state.payout || 0;
  const net = payout - stake;
  let outcome: CasinoOutcome;
  if (net > 0) outcome = state.result === "blackjack" ? "jackpot" : "win";
  else if (net < 0) outcome = "lose";
  else outcome = "neutral"; // 平手
  return { outcome, net };
}

// 圖片渲染失敗時，把牌況寫進 embed 內文的備援文字行。
function gameStatusLines(state: BjDoc): string[] {
  const isPlaying = state.status === "playing";
  const dealerEval = evaluateHand(state.dealerHand);
  const hands = displayHands(state);

  const lines = [
    renderHandLine("莊家", state.dealerHand, dealerEval.total, isPlaying),
  ];
  hands.forEach((h, i) => {
    const ev = evaluateHand(h.cards);
    const label = state.isSplit ? `第 ${i + 1} 手` : "你的";
    const marker =
      isPlaying && i === state.activeIndex && state.isSplit ? " ▶" : "";
    lines.push(renderHandLine(label + marker, h.cards, ev.total, false));
  });
  return lines;
}

export async function renderMessage(
  state: BjDoc,
  {
    username,
    balance,
    userId,
    avatarURL,
  }: {
    username?: string;
    balance?: number;
    userId?: string;
    avatarURL?: string;
  } = {}
) {
  const components =
    state.status === "playing"
      ? [buildButtons(state, balance ?? 0)]
      : state.status === "settled" && state.userId
        ? [buildReplayRow("blackjack", state.userId, { name: username })]
        : [];

  const isPlaying = state.status === "playing";
  const { outcome, net } = settleOutcome(state);

  let files: AttachmentBuilder[] = [];
  let imageName: string | undefined;
  let fallbackLines: string[] = [];
  try {
    const buf = await generateBlackjackCard({
      username,
      state,
      balance: balance ?? 0,
    });
    imageName = `blackjack-${state.gameId}.png`;
    files = [new AttachmentBuilder(buf, { name: imageName })];
  } catch (e) {
    // 圖卡生成失敗就 fallback：把牌況放進 embed 內文
    logger.warn(
      `blackjack card render failed, falling back to text: ${(e as Error).message}`
    );
    fallbackLines = gameStatusLines(state);
  }

  const embed = buildCasinoEmbed({
    game: "🃏 BLACKJACK",
    user: { id: userId || state.userId, displayName: username, avatarURL },
    outcome,
    headline: isPlaying ? null : buildSettleHeadlineLine(state),
    lines: fallbackLines,
    bet: totalStakeOf(state),
    net: isPlaying ? undefined : net,
    balance: isPlaying || typeof balance !== "number" ? undefined : balance,
    imageName,
    footer: isPlaying
      ? state.isSplit
        ? `分牌中 ・ 進行第 ${state.activeIndex + 1} 手`
        : undefined
      : undefined,
  });

  return { content: "", embeds: [embed], components, files };
}

