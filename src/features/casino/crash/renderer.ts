// Crash / 火箭 Discord 訊息 payload 渲染。
//
// 兩種狀態：
//   playing：純文字 + 收手按鈕（每 tick edit，畫圖太貴所以略過）
//   settled：完整結算卡片（贏 / 輸 兩種底色）

import {
  ActionRowBuilder,
  AttachmentBuilder,
  ButtonBuilder,
  ButtonStyle,
} from "discord.js";
import type { ObjectId } from "mongodb";

import { multiplierAt, msOf, type CrashState } from "./engine";
import { buildReplayRow } from "../replay";
import { buildCasinoEmbed, type CasinoOutcome } from "../casinoEmbed";
import type { CrashGameDoc } from "../../../types/db/casino";
import generateCrashCard = require("../../../utils/generateCrashCard");
import logger = require("../../../utils/logger");

/**
 * renderer 同時吃「剛開局的引擎 state（＋gameId）」與「mongo doc」：
 * 前者時間欄位是 epoch ms、後者是 Date，兩邊都靠引擎的 msOf() 正規化。
 */
type CrDoc = (CrashGameDoc | (CrashState & { gameId: string; userId?: string })) & {
  _id?: ObjectId;
};

// 火箭是否還在蓄勢（還沒真的升空）。蓄勢期間 now < startedAt。
function isLaunching(state: CrDoc, now = Date.now()): boolean {
  return now < msOf(state.startedAt);
}

// 發射前確認用 payload：列出本局參數＋玩家必須知道的注意事項，按下確認才扣款開局。
export function buildConfirmPayload({
  bet,
  autocashout,
  balance,
  username,
  userId,
  avatarURL,
}: {
  bet: number;
  autocashout: number | null;
  balance: number;
  username?: string;
  userId: string;
  avatarURL?: string;
}) {
  const autoText =
    autocashout != null
      ? `×${autocashout.toFixed(2)}（達標自動派彩，不必搶按鈕）`
      : "未設定（全程手動收手）";

  const lines = [
    "## 🚀 發射前確認",
    `**下注**：${bet.toLocaleString()} credits`,
    `**自動收手**：${autoText}`,
    `**確認後餘額**：${(balance - bet).toLocaleString()} credits`,
    "",
    "## ⚠️ 開局前請務必看完",
    "・**Discord 訊息每 2 秒才更新一次**，畫面上的倍率不是即時的，你看到的數字可能比真實倍率慢一拍。",
    "・**結算用伺服器真實時間**算，所以你按下收手那瞬間的派彩，**可能比畫面顯示的數字略高**。",
    "・按下「確認發射」立即扣下注金額並升空，**無法取消**。",
  ];

  const embed = buildCasinoEmbed({
    game: "🚀 火箭 — 發射前確認",
    user: { id: userId, displayName: username, avatarURL },
    outcome: "neutral",
    lines,
    bet,
    balance,
  });

  const autoArg = autocashout != null ? autocashout.toFixed(2) : "0";
  const row = new ActionRowBuilder<ButtonBuilder>().addComponents(
    new ButtonBuilder()
      .setCustomId(`cr_start_${userId}_${bet}_${autoArg}`)
      .setLabel("確認發射")
      .setEmoji("🚀")
      .setStyle(ButtonStyle.Success),
    new ButtonBuilder()
      .setCustomId(`cr_cancel_${userId}`)
      .setLabel("取消")
      .setStyle(ButtonStyle.Secondary),
  );

  return {
    content: "",
    embeds: [embed],
    components: [row],
    files: [],
    attachments: [],
  };
}

export function buildCashOutButton(
  state: CrDoc,
  now = Date.now()
): ActionRowBuilder<ButtonBuilder> {
  return new ActionRowBuilder<ButtonBuilder>().addComponents(
    new ButtonBuilder()
      .setCustomId(`cr_cash_${state.gameId}`)
      .setLabel("收手")
      .setEmoji("💰")
      .setStyle(ButtonStyle.Success)
      // 蓄勢中（火箭還沒升空）先關著，等真的起飛才亮
      .setDisabled(state.status !== "playing" || isLaunching(state, now)),
  );
}

export function renderPlayingText(
  state: CrDoc,
  { username, balance }: { username?: string; balance?: number } = {}
): string {
  const now = Date.now();
  const m = multiplierAt(state, now);
  const handle = username ? `@${username}` : "";
  const target =
    state.autocashout != null
      ? ` ・ 自動收手 ×${state.autocashout.toFixed(2)}`
      : "";
  const tail =
    typeof balance === "number"
      ? ` ・ 餘額 ${balance.toLocaleString()}`
      : "";

  // 倍率區塊放大一點，方便看。蓄勢中還沒升空 → 顯示「蓄勢待發」。
  const big = isLaunching(state, now)
    ? "## 🚀 火箭蓄勢待發... 即將升空！"
    : `## 🚀 火箭升空中... ×${m.toFixed(2)}`;
  const meta = `Bet **${state.bet.toLocaleString()}**${handle ? ` ・ ${handle}` : ""}${target}${tail}`;
  const hint = "按下「💰 收手」鎖定當下倍率，慢一步火箭就炸了！";
  const note = "⚠️ DC 訊息更新太快會被限流，畫面上的倍率每隔幾秒才會跳一次，實際數字以伺服器為準（你按下去那一刻的倍率才是真的）";

  return `${big}\n${meta}\n${hint}\n${note}`;
}

// 升空中的 embed 內文行（圖卡太貴，飛行階段只用文字＋每 tick 更新）。
function playingLines(state: CrDoc): string[] {
  const now = Date.now();
  const m = multiplierAt(state, now);
  const headline = isLaunching(state, now)
    ? "## 🚀 火箭蓄勢待發... 即將升空！"
    : `## 🚀 火箭升空中... ×${m.toFixed(2)}`;
  const lines = [
    headline,
    "按下「💰 收手」鎖定當下倍率，慢一步火箭就炸了！",
    "⚠️ DC 訊息更新太快會被限流，畫面上的倍率每隔幾秒才會跳一次，實際數字以伺服器為準（你按下去那一刻的倍率才是真的）",
  ];
  if (state.autocashout != null) {
    lines.push(`自動收手目標：×${state.autocashout.toFixed(2)}`);
  }
  return lines;
}

// 結算時的輸贏判定：回傳顏色用的 outcome 與淨輸贏 net。
function settleOutcome(state: CrDoc): { outcome: CasinoOutcome; net: number | undefined } {
  if (state.status !== "settled") return { outcome: "neutral", net: undefined };
  if (state.result === "cashout") {
    return { outcome: "win", net: (state.payout || 0) - state.bet };
  }
  // 爆炸 → 全輸
  return { outcome: "lose", net: -state.bet };
}

// 圖片渲染失敗時，把結算牌況寫進 embed 內文的備援文字行。
function settledLines(state: CrDoc): string[] {
  const lines: string[] = [];
  if (state.autocashout != null) {
    lines.push(`自動收手目標：×${state.autocashout.toFixed(2)}`);
  }
  lines.push(`本局爆炸倍率：×${state.bust.toFixed(2)}`);
  return lines;
}

export function settleHeadline(state: CrDoc): string {
  if (state.result === "cashout") {
    return `🚀 **成功收手！** ×${state.cashoutAt.toFixed(2)} ＝ +${state.payout.toLocaleString()} credits（本局爆炸於 ×${state.bust.toFixed(2)}）`;
  }
  return `💥 **火箭爆炸！** −${state.bet.toLocaleString()} credits（爆炸於 ×${state.bust.toFixed(2)}${state.autocashout != null ? `，目標 ×${state.autocashout.toFixed(2)}` : ""}）`;
}

export function renderSettledText(
  state: CrDoc,
  { username, balance }: { username?: string; balance?: number } = {}
): string {
  const handle = username ? `@${username}` : "";
  const lines = [
    `🚀 **火箭** ・ Bet: **${state.bet.toLocaleString()}**${handle ? ` ・ ${handle}` : ""}`,
    "─────────────────────",
  ];
  if (state.autocashout != null) {
    lines.push(`自動收手目標：×${state.autocashout.toFixed(2)}`);
  }
  lines.push(`本局爆炸倍率：×${state.bust.toFixed(2)}`);
  lines.push(settleHeadline(state));
  if (typeof balance === "number") {
    lines.push(`餘額：**${balance.toLocaleString()}** credits`);
  }
  return lines.join("\n");
}

// 升空中：火箭還在飛 → neutral 底色，只顯示下注（餘額不顯示，飛行中還沒結算）。
// 註：飛行階段不畫圖卡（太貴），直接把當下倍率塞進 embed 內文行＋頁尾。
export function buildPlayingPayload(
  state: CrDoc,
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
  void balance; // 飛行中不顯示餘額
  const embed = buildCasinoEmbed({
    game: "🚀 火箭",
    user: { id: userId || state.userId, displayName: username, avatarURL },
    outcome: "neutral",
    lines: playingLines(state),
    bet: state.bet,
    footer: `當前倍率 ×${multiplierAt(state, Date.now()).toFixed(2)}${state.autocashout != null ? ` ・ 自動收手 ×${state.autocashout.toFixed(2)}` : ""}`,
  });
  return {
    content: "",
    embeds: [embed],
    components: [buildCashOutButton(state)],
    files: [],
    attachments: [],
  };
}

export async function buildSettledPayload(
  state: CrDoc,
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
  const components = state.userId
    ? [buildReplayRow("crash", state.userId, { name: username })]
    : [];
  const { outcome, net } = settleOutcome(state);

  let files: AttachmentBuilder[] = [];
  let imageName: string | undefined;
  let fallbackLines: string[] = [];
  try {
    const buf = await generateCrashCard({
      username,
      state,
      balance: balance ?? 0,
    });
    imageName = `crash-${state.gameId || "result"}.png`;
    files = [new AttachmentBuilder(buf, { name: imageName })];
  } catch (e) {
    logger.warn(
      `crash card render failed, falling back to text: ${(e as Error).message}`);
    fallbackLines = settledLines(state); // 沒有圖時改用文字呈現本局結果
  }

  const embed = buildCasinoEmbed({
    game: "🚀 火箭",
    user: { id: userId || state.userId, displayName: username, avatarURL },
    outcome,
    headline: settleHeadline(state),
    lines: fallbackLines,
    bet: state.bet,
    net,
    balance: typeof balance === "number" ? balance : undefined,
    imageName,
  });

  return { content: "", embeds: [embed], components, files, attachments: [] };
}
