import {
  ContainerBuilder,
  TextDisplayBuilder,
  SeparatorBuilder,
} from "discord.js";

import { countdown as cfg } from "../../config";
import { daysUntil, isIntervalMode, intervalLabel, hmLabel } from "./countdownService";
import type { claimIntervalReminder, planInterval } from "./countdownService";
import type { CountdownDoc } from "../../types/db";
import type { WithId } from "mongodb";

const COLORS = (): Record<string, number | undefined> => cfg?.colors || {};

type IntervalDoc = CountdownDoc;
type IntervalPlan = Extract<ReturnType<typeof planInterval>, { ok: true }>;
type IntervalClaim = NonNullable<Awaited<ReturnType<typeof claimIntervalReminder>>>;

function epoch(targetAt: Date | string | null | undefined) {
  return Math.floor(new Date(targetAt as Date).getTime() / 1000);
}

function whenLine(targetAt: Date | string | null | undefined) {
  const e = epoch(targetAt);
  return `📅 <t:${e}:F>（<t:${e}:R>）`;
}

function ts(at: Date | string | null | undefined, style = "f") {
  return `<t:${epoch(at)}:${style}>`;
}

function periodLine(doc: IntervalDoc) {
  return `📅 ${ts(doc.startAt)} ～ ${ts(doc.endAt)}`;
}

// 玩家建立的要署名，管理員的公告維持原樣
function byline(doc: CountdownDoc) {
  return doc.byPlayer ? `\n-# 由 <@${doc.createdBy}> 設定` : "";
}

/** 玩家寫的標題與說明不能標記任何人；管理員維持原本的標記權限 */
export function countdownMentions(doc: CountdownDoc) {
  return doc.byPlayer ? { allowedMentions: { parse: [] } } : {};
}

function scheduleLabel(doc: IntervalDoc) {
  const every = intervalLabel(doc.intervalMinutes as number);
  if (doc.dailyStartMin == null || doc.dailyEndMin == null) return every;
  return `${every}（每天 ${hmLabel(doc.dailyStartMin)}～${hmLabel(doc.dailyEndMin)}）`;
}

// 期間提醒建立成功的確認卡。
export function buildIntervalRegisteredContainer(doc: IntervalDoc, plan: IntervalPlan) {
  const container = new ContainerBuilder()
    .setAccentColor(COLORS().interval ?? 0x9b59b6)
    .addTextDisplayComponents(
      new TextDisplayBuilder().setContent(`# 🔔 已建立期間提醒：${doc.title}`),
    )
    .addSeparatorComponents(new SeparatorBuilder());

  if (doc.description) {
    container.addTextDisplayComponents(
      new TextDisplayBuilder().setContent(doc.description),
    );
  }
  container
    .addTextDisplayComponents(
      new TextDisplayBuilder().setContent(
        [
          periodLine(doc),
          `⏱️ ${scheduleLabel(doc)}提醒一次，共 **${plan.remaining}** 次`,
          `下一次：${ts(doc.nextAt)}（${ts(doc.nextAt, "R")}）`,
        ].join("\n"),
      ),
    )
    .addTextDisplayComponents(
      new TextDisplayBuilder().setContent(
        "-# 時間到我會在這個頻道發送提醒；用 `/倒數 刪除` 可以提前停止。",
      ),
    );
  return container;
}

// 期間提醒每次到點的播報卡。
export function buildIntervalAnnouncementContainer(doc: IntervalDoc, claim: IntervalClaim) {
  const container = new ContainerBuilder()
    .setAccentColor(
      claim.isLast ? COLORS().arrival ?? 0x57f287 : COLORS().interval ?? 0x9b59b6,
    )
    .addTextDisplayComponents(
      new TextDisplayBuilder().setContent(`# 🔔 ${doc.title}`),
    )
    .addSeparatorComponents(new SeparatorBuilder());

  if (doc.description) {
    container.addTextDisplayComponents(
      new TextDisplayBuilder().setContent(doc.description),
    );
  }
  const progress = `第 ${Math.min(claim.index, claim.total)}／${claim.total} 次提醒`;
  const tail = claim.isLast
    ? "這是最後一次提醒，期間提醒已結束。"
    : `下一次：${ts(claim.nextAt)}（${ts(claim.nextAt, "R")}）`;
  container.addTextDisplayComponents(
    new TextDisplayBuilder().setContent(`${periodLine(doc)}\n-# ${progress}・${tail}${byline(doc)}`),
  );
  return container;
}

// 建立成功的確認卡。
export function buildRegisteredContainer(doc: CountdownDoc) {
  const left = daysUntil(doc.targetAt);
  const container = new ContainerBuilder()
    .setAccentColor(COLORS().create ?? 0x3498db)
    .addTextDisplayComponents(
      new TextDisplayBuilder().setContent(`# ⏳ 已建立倒數：${doc.title}`),
    )
    .addSeparatorComponents(new SeparatorBuilder());

  if (doc.description) {
    container.addTextDisplayComponents(
      new TextDisplayBuilder().setContent(doc.description),
    );
  }
  container
    .addTextDisplayComponents(
      new TextDisplayBuilder().setContent(
        `${whenLine(doc.targetAt)}\n還剩 **${left}** 天`,
      ),
    )
    .addTextDisplayComponents(
      new TextDisplayBuilder().setContent(
        "-# 我會在剩 30／14／7／3／1 天以及當天，自動在這個頻道提醒。",
      ),
    );
  return container;
}

// 里程碑 / 到期當天的自動播報卡。
export function buildAnnouncementContainer(doc: CountdownDoc, kind: string, days: number) {
  const isArrival = kind === "arrival";
  const urgent = !isArrival && days <= 3;
  const color = isArrival
    ? COLORS().arrival ?? 0x57f287
    : urgent
      ? COLORS().urgent ?? 0xe74c3c
      : COLORS().milestone ?? 0xf1c40f;

  const title = isArrival
    ? `# 🎉 ${doc.title} — 今天就是這天！`
    : `# ⏰ ${doc.title} — 倒數 ${days} 天`;

  const container = new ContainerBuilder()
    .setAccentColor(color)
    .addTextDisplayComponents(new TextDisplayBuilder().setContent(title))
    .addSeparatorComponents(new SeparatorBuilder());

  if (doc.description) {
    container.addTextDisplayComponents(
      new TextDisplayBuilder().setContent(doc.description),
    );
  }
  container.addTextDisplayComponents(
    new TextDisplayBuilder().setContent(whenLine(doc.targetAt) + byline(doc)),
  );
  return container;
}

// /倒數 列表 的卡片。
export function buildListContainer(docs: Array<WithId<CountdownDoc>>) {
  const container = new ContainerBuilder()
    .setAccentColor(COLORS().create ?? 0x3498db)
    .addTextDisplayComponents(
      new TextDisplayBuilder().setContent("# ⏳ 進行中的倒數 / 期間提醒"),
    )
    .addSeparatorComponents(new SeparatorBuilder());

  if (!docs.length) {
    container.addTextDisplayComponents(
      new TextDisplayBuilder().setContent(
        "目前沒有任何倒數。\n-# 用 `/倒數 新增` 建立第一個吧。",
      ),
    );
    return container;
  }

  // 單則訊息文字上限 4000 字，放不下的只報數量
  let chars = 0;
  let shown = 0;
  for (const doc of docs) {
    const left = daysUntil(doc.targetAt);
    const line = isIntervalMode(doc)
      ? `**${doc.title}** — 🔔 期間提醒・${scheduleLabel(doc)}\n${periodLine(doc)}　<#${doc.channelId}>\n下一次：${ts(doc.nextAt, "R")}・由 <@${doc.createdBy}> 設定`
      : `**${doc.title}** — ${left <= 0 ? "今天到期" : `還剩 ${left} 天`}\n${whenLine(doc.targetAt)}　<#${doc.channelId}>\n-# 由 <@${doc.createdBy}> 設定`;
    if (chars + line.length > 3600) break;
    chars += line.length;
    shown += 1;
    container.addTextDisplayComponents(new TextDisplayBuilder().setContent(line));
  }
  const more = docs.length > shown ? `還有 ${docs.length - shown} 個沒列出。` : "";
  container.addTextDisplayComponents(
    new TextDisplayBuilder().setContent(`-# ${more}用 \`/倒數 刪除\` 移除自己建立的倒數。`),
  );
  return container;
}
