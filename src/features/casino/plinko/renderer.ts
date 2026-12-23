// Plinko Discord 訊息 payload 渲染。一翻定生死，只有結果畫面。
// 主視覺是板面圖（generatePlinkoCard）；圖render失敗時退回文字版路徑/落點。

import { AttachmentBuilder } from "discord.js";
import { buildReplayRow } from "../replay";
import { buildCasinoEmbed, type CasinoOutcome } from "../casinoEmbed";
import type { play } from "./engine";
import generatePlinkoCard = require("../../../utils/generatePlinkoCard");
import generatePlinkoGif = require("../../../utils/generatePlinkoGif");
import logger = require("../../../utils/logger");

/** renderer 直接吃 engine.play() 的回傳，不經過 DB */
type PlinkoResult = ReturnType<typeof play>;

export const RISK_LABEL: Record<string, string> = {
  low: "低風險",
  medium: "中風險",
  high: "高風險",
};

function fmtMul(x: number): string {
  return `${x}x`;
}

// 把落點倍率表畫成一行，標出命中的格子。
export function renderBuckets(row: number[], bucket: number): string {
  return row
    .map((m, i) => (i === bucket ? `【${fmtMul(m)}】` : `${fmtMul(m)}`))
    .join(" ");
}

// 用箭頭把落球路徑畫出來（左右擺動）。
function renderPath(path: ("L" | "R")[]): string {
  return path.map((d) => (d === "L" ? "↙" : "↘")).join("");
}

export async function renderMessage(
  result: PlinkoResult,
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
  const { bet, risk, rows, row, bucket, multiplier, payout, net, path } = result;
  const win = payout > bet;
  const breakeven = payout === bet;
  const outcome: CasinoOutcome = win ? "win" : breakeven ? "neutral" : "lose";

  const headline = win
    ? `🎉 **命中 ×${multiplier}！** 拿走 ${payout.toLocaleString()} credits`
    : breakeven
      ? `➖ **打平！** 退回 ${payout.toLocaleString()} credits`
      : `💧 **命中 ×${multiplier}** ・ －${(bet - payout).toLocaleString()} credits`;

  let files: AttachmentBuilder[] = [];
  let imageName: string | undefined;
  let fallbackLines: string[] = [];
  try {
    // 優先產 GIF（球真的掉下來）；失敗退靜態 PNG；再失敗退文字。
    const buf = await generatePlinkoGif(result, { username, balance });
    imageName = `plinko-${bucket}-${rows}.gif`;
    files = [new AttachmentBuilder(buf, { name: imageName })];
  } catch (gifErr) {
    logger.warn(`plinko GIF render failed, trying static card: ${(gifErr as Error).message}`);
    try {
      const buf = await generatePlinkoCard(result, { username, balance });
      imageName = `plinko-${bucket}-${rows}.png`;
      files = [new AttachmentBuilder(buf, { name: imageName })];
    } catch (e) {
      logger.warn(`plinko card render failed, falling back to text: ${(e as Error).message}`);
      fallbackLines = [
        `風險：**${RISK_LABEL[risk] || risk}**　・　排數：**${rows}**　・　落點：第 ${bucket + 1} 格`,
        "```",
        `路徑 ${renderPath(path)}`,
        renderBuckets(row, bucket),
        "```",
      ];
    }
  }

  const components = userId
    ? [buildReplayRow("plinko", userId, { name: username })]
    : [];

  const embed = buildCasinoEmbed({
    game: "🔵 彈珠台",
    user: { id: userId, displayName: username, avatarURL },
    outcome,
    headline,
    lines: fallbackLines,
    bet,
    net,
    balance: typeof balance === "number" ? balance : undefined,
    imageName,
  });

  return { content: "", embeds: [embed], components, files };
}

