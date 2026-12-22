// 開獎公告 + 結果圖卡發送。

import "colors";
import { AttachmentBuilder, type Client, type SendableChannels } from "discord.js";
import { DateTime } from "luxon";

import { casino } from "../../../config";
import generateLotteryResultCard = require("../../../utils/generateLotteryResultCard");
import type { LotteryDrawDoc } from "../../../types/db/casino";
import { getLotteryConfig } from "./numbers";


const TZ = "Asia/Taipei";

/** 公告只讀票券的這幾個欄位（結算中的票券物件與 DB doc 都適用） */
export interface AnnounceTicket {
  ticketId: string;
  userId: string;
  username?: string;
  numbers: number[];
  quantity?: number;
}

export interface DrawResultForAnnounce {
  draw: LotteryDrawDoc;
  tickets?: AnnounceTicket[];
}

export async function announceDrawResult(
  client: Client,
  drawResult: DrawResultForAnnounce,
  options: { skipWinnerDm?: boolean } = {}
): Promise<void> {
  const { skipWinnerDm = false } = options;
  const cfg = casino?.lottery || {};
  const channelId = cfg.announceChannelId;
  if (!channelId) {
    console.log(`[LOTTERY] 無 announceChannelId,跳過公告`.yellow);
    return;
  }
  // 啟動補開獎時頻道可能還沒進 cache,fetch 回來保底。
  const fetched =
    client.channels.cache.get(channelId) ||
    (await client.channels.fetch(channelId).catch(() => null));
  // isTextBased() 窄化的結果含 PartialGroupDMChannel，它沒有 send()
  const channel = fetched?.isTextBased() ? (fetched as SendableChannels) : null;
  if (!channel) {
    console.log(`[LOTTERY] 找不到公告頻道 ${channelId}`.red);
    return;
  }

  const draw = drawResult.draw;
  const tickets = drawResult.tickets || [];
  // quantity 聚合後 tickets 是「doc」數，總張數要累加 quantity（優先用 draw 統計）
  const totalTicketLines =
    draw.totalTickets ?? tickets.reduce((s, t) => s + (t.quantity || 1), 0);
  const lotteryCfg = getLotteryConfig(draw.lotteryType);
  const label = lotteryCfg?.label || draw.lotteryType;
  const emoji = lotteryCfg?.emoji || "🎟";

  const drawnAtLabel = DateTime.fromJSDate(draw.drawnAt || new Date())
    .setZone(TZ)
    .toFormat("yyyy/MM/dd HH:mm");

  const jackpotIds = draw.payout?.jackpot?.ticketIds || [];
  // tickets 可能上萬筆，用 Map 查表（逐筆 .find() 是 O(票數 × 中獎數)）
  const ticketById = new Map(tickets.map((t) => [t.ticketId, t]));
  const jackpotTickets = jackpotIds
    .map((tid) => ticketById.get(tid))
    .filter((t): t is AnnounceTicket => !!t);
  const jackpotWinners = [
    ...new Set(
      jackpotTickets.map(
        (t) => t.username || `User-${String(t.userId || "").slice(-4)}`
      )
    ),
  ];

  // 算圖失敗不能把整則公告一起拖掉：號碼與獎金在內文裡，圖只是好看。
  // 以前這裡沒有 try/catch，算圖一失敗（例如 emoji CDN 慢到吃掉算圖預算）整則
  // 公告就發不出去，啟動補開獎那條路徑還會連 ensureNextDraw 一起跳過。
  let files: AttachmentBuilder[] = [];
  let cardFailed = false;
  try {
    const buf = await generateLotteryResultCard({
      lotteryType: draw.lotteryType,
      drawId: draw.drawId,
      drawNumber: draw.drawNumber,
      drawnAtLabel,
      winningNumbers: draw.winningNumbers,
      specialNumber: draw.specialNumber,
      pool: draw.pool,
      payout: draw.payout,
      totalTickets: totalTicketLines,
      jackpotWinners,
    });
    files = [
      new AttachmentBuilder(buf, { name: `lottery-${draw.drawId}.png` }),
    ];
  } catch (e) {
    cardFailed = true;
    console.log(
      `[LOTTERY] 開獎圖算圖失敗 ${draw.drawId},改發純文字公告:${(e as Error).message}`.yellow
    );
  }

  const winnerLine = (() => {
    const j = draw.payout?.jackpot;
    if (j && j.winnerCount > 0) {
      return `🎉 頭獎中獎 **${j.winnerCount}** 位 ・ 每人 **${j.perWinner.toLocaleString()}** credits`;
    }
    return `🥶 頭獎從缺,彩池滾入下一期`;
  })();

  const rolloverLine = draw.payout?.rolledOver?.amount
    ? `\n滾入下期:**${draw.payout.rolledOver.amount.toLocaleString()}** credits`
    : "";

  const specialZoneLine =
    draw.specialNumber != null ? `\n第二區:**${draw.specialNumber}**` : "";

  const bonus = draw.payout?.bonus;
  const bonusBallWinners = bonus?.bonusBallWinners ?? 0;
  const consecutiveWinners = bonus?.consecutiveWinners ?? 0;
  const bonusBallLine =
    draw.bonusBall != null
      ? `\n🎯 加碼球:**${draw.bonusBall}**` +
        (bonusBallWinners > 0
          ? `（${bonusBallWinners} 張命中,每張 +${(bonus?.bonusBallPrize || 0).toLocaleString()}）`
          : "（無人命中）")
      : "";
  const consecutiveLine =
    consecutiveWinners > 0
      ? `\n🔗 連號加碼:**${consecutiveWinners}** 張中獎號碼含連號,每張 +${(bonus?.consecutivePrize || 0).toLocaleString()}`
      : "";

  // 沒有圖的時候補上本來只畫在圖卡裡的彩池與總張數，資訊量不要縮水。
  const textOnlyLines = cardFailed
    ? `\n彩池:**${(draw.pool || 0).toLocaleString()}** credits` +
      `・本期總張數:**${totalTicketLines.toLocaleString()}**` +
      `\n-# 本期結果圖暫時畫不出來,號碼與獎金以本則公告為準`
    : "";

  // 就地結算但號碼無法還原的期 winningNumbers 會是 null（re-announce 可能直接對這種期
  // 重發）：印「未能還原」而不是讓 .join() 當場爆掉、整則公告發不出去。
  const winningLine = draw.winningNumbers
    ? `**${draw.winningNumbers.join(" ・ ")}**`
    : "**未能還原**";

  await channel.send({
    content:
      `# ${emoji} ${label} 第 ${draw.drawNumber} 期 開獎\n` +
      `中獎號碼:${winningLine}${specialZoneLine}\n` +
      `${winnerLine}${rolloverLine}${bonusBallLine}${consecutiveLine}${textOnlyLines}\n\n` +
      `查詢個人結果:\`/彩券 歷史\``,
    files,
  });

  // DM 通知頭獎得主(補發時略過,避免重複私訊)
  if (skipWinnerDm) {
    console.log(`[LOTTERY] 開獎公告已重發 ${draw.drawId}(略過得主 DM)`.cyan);
    return;
  }
  // 同一位玩家可能有多張頭獎票（不同號碼各一筆 doc），合併成一封 DM
  const dmByUser = new Map<
    string,
    { userId: string; tickets: number; comboCount: number; combos: string[] }
  >();
  for (const t of jackpotTickets) {
    let d = dmByUser.get(t.userId);
    if (!d) {
      d = { userId: t.userId, tickets: 0, comboCount: 0, combos: [] };
      dmByUser.set(t.userId, d);
    }
    d.tickets += t.quantity || 1;
    d.comboCount += 1;
    if (d.combos.length < 5) d.combos.push(t.numbers.join(" ・ "));
  }
  const perWinner = draw.payout?.jackpot?.perWinner || 0;
  for (const d of dmByUser.values()) {
    try {
      const user = await client.users.fetch(d.userId).catch(() => null);
      if (!user) continue;
      const totalWon = perWinner * d.tickets;
      const qtyNote =
        d.tickets > 1 ? `（${d.tickets} 張 × ${perWinner.toLocaleString()}）` : "";
      const comboLine =
        d.combos.map((c) => `**${c}**`).join("、") +
        (d.comboCount > d.combos.length ? `…等 ${d.comboCount} 組` : "");
      await user.send(
        `🎉 ${label} 第 ${draw.drawNumber} 期 你的票 ${comboLine} 中了頭獎!\n` +
        `獎金:**${totalWon.toLocaleString()}** credits${qtyNote} 已入帳。`
      ).catch(() => {});
    } catch (err) {
      console.log(`[LOTTERY] 頭獎 DM 失敗 ${d.userId}:${(err as Error).message}`.yellow);
    }
  }

  console.log(`[LOTTERY] 開獎公告已發 ${draw.drawId}`.cyan);
}
