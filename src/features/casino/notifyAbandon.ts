// 賭場牌局被自動清理 / 退款後，主動 DM 通知玩家款項去向。
// 用 Embed 呈現，乾淨好看；不丟例外、不阻塞結算流程。

import { EmbedBuilder, type Client } from "discord.js";
import { MONEY_EMOJI } from "../../constants/coin";
import { gameShortLabel } from "./gameLabels";
import logger = require("../../utils/logger");

/** 清理的原因，決定標題與顏色 */
export type AbandonKind = "refund" | "cashout" | "win" | "lose" | "bust";

export const COLORS: Record<AbandonKind, number> = {
  refund: 0x2ecc71,
  cashout: 0x2ecc71,
  win: 0xf1c40f,
  lose: 0x95a5a6,
  bust: 0xe74c3c,
};

export interface AbandonOptions {
  game: string;
  kind: AbandonKind;
  amount?: number;
  detail?: string;
}

function buildAbandonEmbed({
  game,
  kind,
  amount = 0,
  detail,
}: AbandonOptions): EmbedBuilder {
  const name = gameShortLabel(game);
  const d = detail ? `（${detail}）` : "";
  const amt = `**${Number(amount).toLocaleString()}** ${MONEY_EMOJI}`;

  let title: string;
  let desc: string;
  switch (kind) {
    case "cashout":
      title = "🧹 自動收手";
      desc = `你的 **${name}** 閒置太久自動收手${d}\n已派彩 ${amt} 入帳`;
      break;
    case "win":
      title = "🎉 自動開獎・中獎";
      desc = `你的 **${name}** 閒置自動開獎${d}，恭喜中獎！\n已派彩 ${amt} 入帳`;
      break;
    case "lose":
      title = "🧹 自動開獎";
      desc = `你的 **${name}** 閒置自動開獎${d}\n可惜這次沒中，再接再厲！`;
      break;
    case "bust":
      title = "🧹 自動結算";
      desc = `你的 **${name}** 閒置自動結算${d}\n可惜沒能及時收手，這局未派彩`;
      break;
    case "refund":
    default:
      title = "🧹 自動退款";
      desc = `你的 **${name}** 閒置太久自動結束${d}\n已全額退回 ${amt}`;
      break;
  }
  return new EmbedBuilder()
    .setColor(COLORS[kind] || COLORS.refund)
    .setTitle(title)
    .setDescription(desc);
}

// 單人牌局清理通知（refund / cashout / win / lose / bust）
export async function notifyAbandon(
  client: Client,
  userId: string,
  opts: AbandonOptions
): Promise<void> {
  try {
    const user = await client.users.fetch(userId).catch(() => null);
    if (!user) return;
    await user.send({ embeds: [buildAbandonEmbed(opts)] }).catch(() => {});
  } catch (e) {
    logger.warn(`[CASINO] 清理 DM 失敗 ${userId}:${(e as Error).message}`);
  }
}

// 自訂 Embed DM（群組遊戲退款等情境）
export async function notifyEmbed(
  client: Client,
  userId: string,
  {
    title,
    description,
    color = COLORS.refund,
  }: { title?: string; description?: string; color?: number } = {}
): Promise<void> {
  try {
    const user = await client.users.fetch(userId).catch(() => null);
    if (!user) return;
    const embed = new EmbedBuilder().setColor(color);
    if (title) embed.setTitle(title);
    if (description) embed.setDescription(description);
    await user.send({ embeds: [embed] }).catch(() => {});
  } catch (e) {
    logger.warn(`[CASINO] DM 失敗 ${userId}:${(e as Error).message}`);
  }
}
