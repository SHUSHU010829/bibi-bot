// 刮刮樂（對中獎號碼版）Discord 訊息 payload 渲染。
//
// 主視覺是刮刮卡圖（generateScratchCard）：上方幸運號碼、下方 3×3 你的號碼。
// 按鈕是刮開介面：未刮 ❓，刮開後顯示號碼；對中幸運號碼的格變綠。

import {
  ActionRowBuilder,
  AttachmentBuilder,
  ButtonBuilder,
  ButtonStyle,
} from "discord.js";
import type { ObjectId } from "mongodb";

import { isMatch } from "./engine";
import { buildReplayRow } from "../replay";
import { buildCasinoEmbed, type CasinoOutcome } from "../casinoEmbed";
import type { ScratchGameDoc } from "../../../types/db/casino";
import generateScratchCard = require("../../../utils/generateScratchCard");
import logger = require("../../../utils/logger");

/** renderer 吃的是 mongo doc（引擎 state + gameId / userId 等綁定欄位） */
type ScDoc = ScratchGameDoc & { _id?: ObjectId };

interface CellFace {
  label: string | null;
  emoji: string | undefined;
  style: ButtonStyle;
  disabled: boolean;
}

function cellFace(state: ScDoc, idx: number): CellFace {
  const revealed = state.revealed.includes(idx);
  if (!revealed) {
    return { label: null, emoji: "❓", style: ButtonStyle.Secondary, disabled: false };
  }
  const matched = isMatch(state, idx);
  return {
    label: String(state.cells[idx].number),
    emoji: matched ? "🎯" : undefined,
    style: matched ? ButtonStyle.Success : ButtonStyle.Secondary,
    disabled: true,
  };
}

export function buildCardRows(state: ScDoc): ActionRowBuilder<ButtonBuilder>[] {
  const rows: ActionRowBuilder<ButtonBuilder>[] = [];
  for (let r = 0; r < 3; r += 1) {
    const row = new ActionRowBuilder<ButtonBuilder>();
    for (let c = 0; c < 3; c += 1) {
      const idx = r * 3 + c;
      const face = cellFace(state, idx);
      const btn = new ButtonBuilder()
        .setCustomId(`sc_c${idx}_${state.gameId}`)
        .setStyle(face.style)
        .setDisabled(face.disabled);
      if (face.label) btn.setLabel(face.label);
      if (face.emoji) btn.setEmoji(face.emoji);
      row.addComponents(btn);
    }
    rows.push(row);
  }
  return rows;
}

function buildAllRow(state: ScDoc): ActionRowBuilder<ButtonBuilder> {
  return new ActionRowBuilder<ButtonBuilder>().addComponents(
    new ButtonBuilder()
      .setCustomId(`sc_all_${state.gameId}`)
      .setLabel("全部刮開")
      .setEmoji("🪙")
      .setStyle(ButtonStyle.Primary)
  );
}

function matchedNumbers(state: ScDoc): number[] {
  const nums: number[] = [];
  for (let i = 0; i < state.cells.length; i += 1) {
    if (isMatch(state, i)) nums.push(state.cells[i].number);
  }
  return nums;
}

export function settleHeadline(state: ScDoc): string {
  if (state.result === "win") {
    const nums = matchedNumbers(state);
    const head =
      nums.length > 1
        ? `🎯 **連中 ${nums.length} 格（${nums.join("・")}）！**`
        : `🎯 **對中 ${nums[0]}！**`;
    return `${head} 合計 ×${state.multiplier} → 拿走 ${state.payout.toLocaleString()} credits`;
  }
  return `🎫 **銘謝惠顧…** 沒對中任何幸運號碼，再來一張試試！`;
}

function settleOutcome(state: ScDoc): { outcome: CasinoOutcome; net: number | undefined } {
  if (state.status === "playing") return { outcome: "neutral", net: undefined };
  return state.result === "win"
    ? { outcome: "win", net: (state.payout || 0) - state.bet }
    : { outcome: "lose", net: -state.bet };
}

export async function renderMessage(
  state: ScDoc,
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
  const isPlaying = state.status === "playing";
  const { outcome, net } = settleOutcome(state);

  let files: AttachmentBuilder[] = [];
  let imageName: string | undefined;
  let fallbackLines: string[] = [];
  try {
    const buf = await generateScratchCard(state, { username, balance });
    imageName = `scratch-${state.gameId}-${state.revealed.length}.png`;
    files = [new AttachmentBuilder(buf, { name: imageName })];
  } catch (e) {
    logger.warn(
      `scratch card render failed, falling back to text: ${(e as Error).message}`
    );
    fallbackLines = isPlaying
      ? [
          `幸運號碼：**${state.luckyNumbers.join("・")}**`,
          `刮開你的號碼，對中任一個就中獎！（已刮 ${state.revealed.length}/9）`,
          "-# 逐格刮，或按「全部刮開」一次揭曉",
        ]
      : [];
  }

  const components = isPlaying
    ? [...buildCardRows(state), buildAllRow(state)]
    : state.userId
      ? [...buildCardRows(state), buildReplayRow("scratch", state.userId, { name: username })]
      : buildCardRows(state);

  const themeEmoji = state.themeEmoji || "🎫";
  const themeSuffix = state.themeName ? `・${state.themeName}` : "";
  const embed = buildCasinoEmbed({
    game: `${themeEmoji} 刮刮樂${themeSuffix}`,
    user: { id: userId || state.userId, displayName: username, avatarURL },
    outcome,
    headline: isPlaying ? null : settleHeadline(state),
    lines: fallbackLines,
    bet: state.bet,
    net: isPlaying ? undefined : net,
    balance: isPlaying || typeof balance !== "number" ? undefined : balance,
    imageName,
  });

  return { content: "", embeds: [embed], components, files };
}
