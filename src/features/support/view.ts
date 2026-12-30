import {
  ActionRowBuilder,
  ButtonBuilder,
  ButtonStyle,
  ContainerBuilder,
  SeparatorBuilder,
  TextDisplayBuilder,
} from "discord.js";

import { support } from "../../config";
import type { CommandIds } from "../help/commandIndex";
import type { AiAnswer } from "./aiAnswer";
import type { KeywordResult } from "./keywordAnswer";
import { docFor, matchPath, mentionPath, type CommandEntry, type Knowledge } from "./knowledge";
import type { LimitResult } from "./limits";

const ANSWER_COLOR = 0x5865f2;
const ERROR_COLOR = 0xe74c3c;
const MAX_DOC_BUTTONS = 2;

const text = (content: string) => new TextDisplayBuilder().setContent(content);

function addDocButtons(container: ContainerBuilder, entries: CommandEntry[]) {
  const docs = new Map(
    entries.map((e) => docFor(e.path)).filter((d) => d !== null).map((d) => [d.url, d] as const),
  );
  if (!docs.size) return;
  container.addActionRowComponents(
    new ActionRowBuilder<ButtonBuilder>().addComponents(
      [...docs.values()].slice(0, MAX_DOC_BUTTONS).map((d) =>
        new ButtonBuilder().setLabel(`${d.title}說明`).setEmoji("📖").setStyle(ButtonStyle.Link).setURL(d.url),
      ),
    ),
  );
}

const commandLine = (ids: CommandIds) => (e: CommandEntry) => `▸ ${mentionPath(ids, e)}　${e.description}`;

/** 把回答裡的指令換成可以點的指令 */
const withMentions = (answer: string, knowledge: Knowledge, ids: CommandIds) =>
  answer.replace(/`(\/[^`]+)`/g, (whole, path: string) => {
    const match = matchPath(knowledge, path);
    return match?.exact ? mentionPath(ids, match.entry) : whole;
  });

/** 閒聊就像一般人回訊息：純文字，不附指令清單、按鈕與說明 */
export const buildChatText = (result: AiAnswer, knowledge: Knowledge, ids: CommandIds) =>
  withMentions(result.answer, knowledge, ids);

function answerContainer(result: AiAnswer, knowledge: Knowledge, ids: CommandIds) {
  const answer = withMentions(result.answer, knowledge, ids);
  const container = new ContainerBuilder().setAccentColor(ANSWER_COLOR).addTextDisplayComponents(text(answer));
  if (result.commands.length) {
    container
      .addSeparatorComponents(new SeparatorBuilder())
      .addTextDisplayComponents(text(result.commands.map(commandLine(ids)).join("\n")));
    addDocButtons(container, result.commands);
  }
  return container;
}

export const buildAiContainer = (result: AiAnswer, knowledge: Knowledge, ids: CommandIds) =>
  answerContainer(result, knowledge, ids).addTextDisplayComponents(
    text("-# AI 回答，可能有誤。完整指令說明請用 /help"),
  );

export const buildTicketAnswerContainer = (result: AiAnswer, knowledge: Knowledge, ids: CommandIds) =>
  answerContainer(result, knowledge, ids).addTextDisplayComponents(
    text("-# AI 回答，可能有誤。沒有解決的話，直接在這裡繼續說；管理團隊也看得到這張單"),
  );

export function buildTicketReportContainer(report: {
  kind: "bug" | "wish";
  title: string;
  summary: string;
  followUp: string;
}) {
  const container = new ContainerBuilder()
    .setAccentColor(ANSWER_COLOR)
    .addTextDisplayComponents(
      text(`## 📝 ${report.kind === "bug" ? "已記下這個問題" : "已記下這個許願"}\n**${report.title}**\n${report.summary}`),
    );
  if (report.followUp) {
    container.addSeparatorComponents(new SeparatorBuilder()).addTextDisplayComponents(text(`❓ ${report.followUp}`));
  }
  return container.addTextDisplayComponents(
    text("-# AI 整理，會交給管理員決定怎麼處理。有寫錯或要補充，直接在這裡說就會更新"),
  );
}

export function buildKeywordContainer({ matches, renamed }: KeywordResult, ids: CommandIds) {
  if (!matches.length && !renamed.length) {
    return new ContainerBuilder()
      .setAccentColor(ERROR_COLOR)
      .addTextDisplayComponents(text("## ❌ 找不到相關的指令"))
      .addSeparatorComponents(new SeparatorBuilder())
      .addTextDisplayComponents(
        text(`換個說法，或直接寫出功能名稱再問一次，例如：\n${support.examples.map((e) => `・${e}`).join("\n")}`),
      )
      .addTextDisplayComponents(text("-# 用 /help 可以依分類瀏覽全部指令"));
  }

  const container = new ContainerBuilder()
    .setAccentColor(ANSWER_COLOR)
    .addTextDisplayComponents(text("## 💡 你可能在找這些指令"));
  if (renamed.length) {
    container.addTextDisplayComponents(
      text(renamed.map((r) => `🔁 \`/${r.oldName}\` 已搬到 \`${r.target}\``).join("\n")),
    );
  }
  if (matches.length) {
    container.addTextDisplayComponents(text(matches.map(commandLine(ids)).join("\n")));
    const [top] = matches;
    if (top.params.length) {
      container.addSeparatorComponents(new SeparatorBuilder()).addTextDisplayComponents(
        text(
          `**/${top.path} 要填的內容**\n${top.params
            .map((p) => `・${p.name}（${p.required ? "必填" : "選填"}）${p.description}`)
            .join("\n")}`,
        ),
      );
    }
    addDocButtons(container, matches);
  }
  return container.addTextDisplayComponents(text("-# 不是你要的？用 /help 可以依分類瀏覽全部指令"));
}

export function buildIntroContainer() {
  return new ContainerBuilder()
    .setAccentColor(ANSWER_COLOR)
    .addTextDisplayComponents(
      text(
        `## 💬 指令問題可以直接問我\n標記我再加上問題就好，例如：\n${support.examples.map((e) => `・${e}`).join("\n")}`,
      ),
    )
    .addTextDisplayComponents(text("-# 用 /help 可以依分類瀏覽全部指令"));
}

function formatWait(ms: number) {
  const minutes = Math.ceil(ms / 60_000);
  if (ms < 60_000) return `${Math.ceil(ms / 1000)} 秒`;
  return minutes < 60 ? `${minutes} 分鐘` : `${Math.ceil(minutes / 60)} 小時`;
}

export function buildLimitContainer(limit: Extract<LimitResult, { ok: false }>) {
  const wait = formatWait(limit.retryAfterMs);
  const [title, detail] =
    limit.reason === "cooldown"
      ? ["## ⏳ 問太快了", `每 ${support.cooldownSeconds} 秒可以問一題，再等 ${wait}就能問下一題。`]
      : ["## ⏳ 今天的提問次數用完了", `每人 24 小時內最多問 ${support.dailyPerUser} 題，約 ${wait}後可以再問。`];
  return noticeContainer(title, detail);
}

export const buildTooLongContainer = (length: number) =>
  noticeContainer(
    "## ❌ 問題太長了",
    `最多 ${support.maxQuestionLength} 字，你寫了 ${length} 字。請縮短後再問一次。`,
  );

function noticeContainer(title: string, detail: string) {
  return new ContainerBuilder()
    .setAccentColor(ERROR_COLOR)
    .addTextDisplayComponents(text(title))
    .addSeparatorComponents(new SeparatorBuilder())
    .addTextDisplayComponents(text(detail))
    .addTextDisplayComponents(text("-# 急著查的話，用 /help 可以直接看指令說明"));
}
