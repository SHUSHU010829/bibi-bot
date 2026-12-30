import {
  ActionRowBuilder,
  ButtonBuilder,
  ButtonStyle,
  ContainerBuilder,
  SeparatorBuilder,
  StringSelectMenuBuilder,
  TextDisplayBuilder,
} from "discord.js";

import type { SupportReportDoc, SupportReportKind, SupportReportStatus } from "../../types/db";
import { NEXT_STATUS } from "./reportService";
import { clip } from "./text";

const COLOR = 0xffa500;
const LIST_LIMIT = 25;
const NOTE_LENGTH = 500;
const TICKET_LINKS = 5;

const KIND: Record<SupportReportKind, { emoji: string; label: string }> = {
  bug: { emoji: "🐛", label: "錯誤回報" },
  wish: { emoji: "✨", label: "許願" },
  unsorted: { emoji: "📄", label: "未整理" },
};

export const STATUS: Record<SupportReportStatus, { label: string; button: string; notice: string }> = {
  open: { label: "等你決定", button: "", notice: "" },
  accepted: {
    label: "要處理",
    button: "要處理",
    notice: "## 📌 管理員確認了這個回報\n已排入處理，有結果會再到這裡通知你。",
  },
  fixed: {
    label: "已處理",
    button: "已處理好",
    notice: "## ✅ 這個回報已經處理好了\n麻煩再試一次，還有狀況就直接在這裡說。",
  },
  declined: {
    label: "不處理",
    button: "不處理",
    notice: "## 📪 管理員看過這個回報了\n這次決定先不調整。想補充的話，可以直接在這裡說。",
  },
};

const BUTTON_STYLE: Partial<Record<SupportReportStatus, ButtonStyle>> = {
  accepted: ButtonStyle.Primary,
  fixed: ButtonStyle.Success,
};

const text = (content: string) => new TextDisplayBuilder().setContent(content);

export function buildDigestContainer(reports: SupportReportDoc[]) {
  const open = reports.filter((r) => r.status === "open");
  const accepted = reports.filter((r) => r.status === "accepted");
  // 等決定的排前面；超過選單上限的先不列，處理掉幾筆後就會出現
  const listed = [...open, ...accepted].slice(0, LIST_LIMIT);
  const line = (r: SupportReportDoc) =>
    `${KIND[r.kind].emoji} ${r.title}${r.tickets.length > 1 ? `（${r.tickets.length} 張單）` : ""}`;
  const section = (label: string, status: SupportReportStatus, total: number) => {
    const lines = listed.filter((r) => r.status === status).map(line);
    return lines.length ? text(`**${label}（${total}）**\n${lines.join("\n")}`) : null;
  };

  const container = new ContainerBuilder().setAccentColor(COLOR).addTextDisplayComponents(text("## 📋 票務回報彙整"));
  for (const part of [
    section("等你決定", "open", open.length),
    section("已決定要處理", "accepted", accepted.length),
  ]) {
    if (part) container.addTextDisplayComponents(part);
  }
  return container
    .addActionRowComponents(
      new ActionRowBuilder<StringSelectMenuBuilder>().addComponents(
        new StringSelectMenuBuilder()
          .setCustomId("supportReport_pick")
          .setPlaceholder("選一筆看說明並決定怎麼處理")
          .addOptions(
            listed.map((r) => ({
              label: r.title,
              description: `${KIND[r.kind].label}・${STATUS[r.status].label}`,
              emoji: KIND[r.kind].emoji,
              value: r._id!.toHexString(),
            })),
          ),
      ),
    )
    .addTextDisplayComponents(
      text(
        reports.length > listed.length
          ? `-# 還有 ${reports.length - listed.length} 筆沒列出，先處理完上面的就會出現`
          : "-# 有新的回報時，每天整理一次",
      ),
    );
}

export function buildReportContainer(report: SupportReportDoc) {
  const id = report._id!.toHexString();
  // 有補充說明的單優先列，才不會被後來加入的單擠掉
  const shown = [...report.tickets.filter((t) => t.note), ...report.tickets.filter((t) => !t.note)].slice(0, TICKET_LINKS);
  const tickets = shown.map((t) => `<#${t.channelId}>${t.note ? `：${clip(t.note, NOTE_LENGTH)}` : ""}`).join("\n");
  const hidden = report.tickets.length - shown.length;
  const container = new ContainerBuilder()
    .setAccentColor(COLOR)
    .addTextDisplayComponents(
      text(
        `## ${KIND[report.kind].emoji} ${report.title}\n` +
          `狀態：${STATUS[report.status].label}・${report.tickets.length} 張單・<t:${Math.floor(report.createdAt.getTime() / 1000)}:R>`,
      ),
    )
    .addSeparatorComponents(new SeparatorBuilder())
    .addTextDisplayComponents(text(report.summary))
    .addTextDisplayComponents(text(`**票務**\n${tickets}${hidden > 0 ? `\n-# 還有 ${hidden} 張單沒列出` : ""}`));

  const next = NEXT_STATUS[report.status] || [];
  if (next.length) {
    container
      .addActionRowComponents(
        new ActionRowBuilder<ButtonBuilder>().addComponents(
          next.map((status) =>
            new ButtonBuilder()
              .setCustomId(`supportReport_${status}_${id}`)
              .setLabel(STATUS[status].button)
              .setStyle(BUTTON_STYLE[status] ?? ButtonStyle.Secondary),
          ),
        ),
      )
      .addTextDisplayComponents(text("-# 按下後會在票務裡通知玩家"));
  }
  return container;
}

export const buildDecisionNotice = (status: SupportReportStatus) =>
  new ContainerBuilder().setAccentColor(COLOR).addTextDisplayComponents(text(STATUS[status].notice));
