// HI-LO Discord 訊息 payload 渲染。
// 開局與每次按鈕互動共用同一份。

import {
  ActionRowBuilder,
  AttachmentBuilder,
  ButtonBuilder,
  ButtonStyle,
} from "discord.js";
import type { ObjectId } from "mongodb";
import { MONEY_EMOJI } from "../../../constants/coin";

import { calcOdds, valueOf } from "./engine";
import type { Card } from "../blackjack/deck";
import { buildReplayRow } from "../replay";
import { buildCasinoEmbed, type CasinoOutcome } from "../casinoEmbed";
import type { HiloGameDoc } from "../../../types/db/casino";
import generateHiloCard = require("../../../utils/generateHiloCard");
import logger = require("../../../utils/logger");

/** renderer 吃的是 mongo doc（引擎 state + gameId / userId 等綁定欄位） */
type HlDoc = HiloGameDoc & { _id?: ObjectId };

const SUIT_EMOJI: Record<string, string> = { S: "♠", H: "♥", D: "♦", C: "♣" };
const RANK_LABEL: Record<string, string> = {
  A: "A", T: "10", J: "J", Q: "Q", K: "K",
  2: "2", 3: "3", 4: "4", 5: "5", 6: "6", 7: "7", 8: "8", 9: "9",
};

export function formatCard(card: Card | null | undefined): string {
  if (!card) return "??";
  return `${RANK_LABEL[card[0]]}${SUIT_EMOJI[card[1]]}`;
}

export function buildButtons(state: HlDoc): ActionRowBuilder<ButtonBuilder> {
  const gameId = state.gameId;
  const playing = state.status === "playing";
  const odds = playing
    ? calcOdds(state.baseCard, state.deck, state.houseEdge)
    : null;

  const hiMul = odds?.multipliers.hi || 0;
  const loMul = odds?.multipliers.lo || 0;
  const sameMul = odds?.multipliers.same || 0;
  const canCashOut = playing && state.wins > 0;

  const hiLabel = hiMul > 0 ? `HI ×${hiMul.toFixed(2)}` : "HI ×—";
  const loLabel = loMul > 0 ? `LO ×${loMul.toFixed(2)}` : "LO ×—";
  const sameLabel =
    sameMul > 0 ? `SAME ×${sameMul.toFixed(2)}` : "SAME ×—";

  const cashOutAmount = canCashOut
    ? Math.floor(state.bet * state.accMultiplier + 1e-9)
    : 0;
  const cashOutLabel = canCashOut
    ? `收手 +${cashOutAmount.toLocaleString()}`
    : "收手";

  return new ActionRowBuilder<ButtonBuilder>().addComponents(
    new ButtonBuilder()
      .setCustomId(`hl_hi_${gameId}`)
      .setLabel(hiLabel)
      .setEmoji("⬆️")
      .setStyle(ButtonStyle.Primary)
      .setDisabled(!playing || hiMul <= 0),
    new ButtonBuilder()
      .setCustomId(`hl_lo_${gameId}`)
      .setLabel(loLabel)
      .setEmoji("⬇️")
      .setStyle(ButtonStyle.Primary)
      .setDisabled(!playing || loMul <= 0),
    new ButtonBuilder()
      .setCustomId(`hl_same_${gameId}`)
      .setLabel(sameLabel)
      .setEmoji("🟰")
      .setStyle(ButtonStyle.Secondary)
      .setDisabled(!playing || sameMul <= 0),
    new ButtonBuilder()
      .setCustomId(`hl_cash_${gameId}`)
      .setLabel(cashOutLabel)
      .setEmoji("💰")
      .setStyle(ButtonStyle.Success)
      .setDisabled(!canCashOut)
  );
}

export function settleHeadline(state: HlDoc): string {
  switch (state.result) {
    case "cashout":
      return `${MONEY_EMOJI} **收手成功！** 拿走 ${state.payout.toLocaleString()} credits（×${state.accMultiplier.toFixed(2)}）`;
    case "lose":
      return `💸 **猜錯了！** －${state.bet.toLocaleString()} credits，下次加油！`;
    case "win":
      return `🏆 **滿關獎勵！** ＋${state.payout.toLocaleString()} credits`;
    default:
      return "";
  }
}

export function renderText(
  state: HlDoc,
  { username, balance }: { username?: string; balance?: number } = {}
): string {
  const last = state.history[state.history.length - 1];
  const isPlaying = state.status === "playing";
  const handle = username ? `@${username}` : "";

  const odds = isPlaying
    ? calcOdds(state.baseCard, state.deck, state.houseEdge)
    : null;

  const lines = [
    `🎴 **HI-LO** ・ Bet: **${state.bet.toLocaleString()}**${handle ? ` ・ ${handle}` : ""}`,
    "─────────────────────",
    `底牌：[ ${formatCard(state.baseCard)} ] ＝ ${valueOf(state.baseCard)}`,
  ];

  if (last) {
    const tag = last.correct ? "✅ 對" : "❌ 錯";
    lines.push(
      `上一把：猜 ${last.guess.toUpperCase()} → 翻出 [ ${formatCard(last.drawn)} ] ${tag}`
    );
  }

  lines.push(
    `連勝：${state.wins} ・ 累積倍率：×${state.accMultiplier.toFixed(2)}`
  );

  if (isPlaying && odds) {
    const m = odds.multipliers;
    const fmt = (x: number) => (x > 0 ? `×${x.toFixed(2)}` : "×—");
    lines.push(
      `下一張：HI ${fmt(m.hi)} ・ LO ${fmt(m.lo)} ・ SAME ${fmt(m.same)}`
    );
    if (state.wins > 0) {
      const cash = Math.floor(state.bet * state.accMultiplier + 1e-9);
      lines.push(`收手可拿：**${cash.toLocaleString()}** credits`);
    }
  }

  if (!isPlaying) {
    lines.push("─────────────────────");
    lines.push(settleHeadline(state));
    if (typeof balance === "number") {
      lines.push(`餘額：**${balance.toLocaleString()}** credits`);
    }
  }

  return lines.join("\n");
}

// 結算時的輸贏判定：回傳顏色用的 outcome 與淨輸贏 net。
function settleOutcome(state: HlDoc): { outcome: CasinoOutcome; net: number | undefined } {
  if (state.status === "playing") return { outcome: "neutral", net: undefined };
  switch (state.result) {
    case "lose":
      return { outcome: "lose", net: -state.bet };
    case "cashout":
    case "win":
      return { outcome: "win", net: (state.payout || 0) - state.bet };
    default:
      return { outcome: "neutral", net: undefined };
  }
}

// 圖片渲染失敗時，把牌況寫進 embed 內文的備援文字行。
function gameStatusLines(state: HlDoc): string[] {
  const last = state.history[state.history.length - 1];
  const isPlaying = state.status === "playing";
  const odds = isPlaying
    ? calcOdds(state.baseCard, state.deck, state.houseEdge)
    : null;
  const lines = [
    `底牌：[ ${formatCard(state.baseCard)} ] ＝ ${valueOf(state.baseCard)}`,
  ];
  if (last) {
    const tag = last.correct ? "✅ 對" : "❌ 錯";
    lines.push(
      `上一把：猜 ${last.guess.toUpperCase()} → 翻出 [ ${formatCard(last.drawn)} ] ${tag}`
    );
  }
  lines.push(`連勝：${state.wins} ・ 累積倍率：×${state.accMultiplier.toFixed(2)}`);
  if (isPlaying && odds) {
    const m = odds.multipliers;
    const fmt = (x: number) => (x > 0 ? `×${x.toFixed(2)}` : "×—");
    lines.push(`下一張：HI ${fmt(m.hi)} ・ LO ${fmt(m.lo)} ・ SAME ${fmt(m.same)}`);
  }
  return lines;
}

export async function renderMessage(
  state: HlDoc,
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
      ? [buildButtons(state)]
      : state.status === "settled" && state.userId
        ? [buildReplayRow("hilo", state.userId, { name: username })]
        : [];

  const isPlaying = state.status === "playing";
  const { outcome, net } = settleOutcome(state);

  let files: AttachmentBuilder[] = [];
  let imageName: string | undefined;
  let fallbackLines: string[] = [];
  try {
    const buf = await generateHiloCard({
      username,
      state,
      balance: balance ?? 0,
    });
    imageName = `hilo-${state.gameId}.png`;
    files = [new AttachmentBuilder(buf, { name: imageName })];
  } catch (e) {
    logger.warn(
      `hilo card render failed, falling back to text: ${(e as Error).message}`
    );
    fallbackLines = gameStatusLines(state); // 沒有圖時改用文字呈現牌況
  }

  const embed = buildCasinoEmbed({
    game: "🎴 HI-LO",
    user: { id: userId || state.userId, displayName: username, avatarURL },
    outcome,
    headline: isPlaying ? null : settleHeadline(state),
    lines: fallbackLines,
    bet: state.bet,
    net: isPlaying ? undefined : net,
    balance: isPlaying || typeof balance !== "number" ? undefined : balance,
    imageName,
    footer: isPlaying
      ? `累積倍率 ×${state.accMultiplier.toFixed(2)} ・ 連勝 ${state.wins}`
      : undefined,
  });

  return { content: "", embeds: [embed], components, files };
}
