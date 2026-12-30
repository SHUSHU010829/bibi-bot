import {
  ActionRowBuilder,
  ButtonBuilder,
  ButtonStyle,
  ContainerBuilder,
  ModalBuilder,
  StringSelectMenuBuilder,
  TextInputBuilder,
  TextInputStyle,
  type Client,
} from "discord.js";
import { festival } from "../../config";
import type { LanternRiddleDoc } from "../../types/db";
import * as clock from "./clock";
import * as rules from "./lanternRules";
import * as service from "./lanternService";
import { ERROR_COLOR, OK_COLOR, absTime, divider, eligibilityText, errorContainer, relTime, text } from "./ui";

const cfg = festival.lantern;
const COLOR = 0xe17055;
const PAGE_SIZE = 8;

const row = (...buttons: ButtonBuilder[]) => new ActionRowBuilder<ButtonBuilder>().addComponents(...buttons);
const button = (id: string, label: string, emoji: string, style = ButtonStyle.Secondary) =>
  new ButtonBuilder().setCustomId(id).setLabel(label).setEmoji(emoji).setStyle(style);

const authorText = (l: LanternRiddleDoc) => (l.authorId ? `<@${l.authorId}>` : "鎮公所");
/** 選單文字上限照 UTF-16 算，但不能從表情符號中間切開 */
function clip(raw: string, max: number): string {
  const s = raw.replace(/\s+/g, " ");
  if (s.length <= max) return s;
  let out = "";
  for (const ch of s) {
    if (out.length + ch.length > max - 1) break;
    out += ch;
  }
  return `${out}…`;
}
/** 玩家寫的字放進 Markdown 前先跳脫，免得排版被弄壞 */
const safe = (s: string) => s.replace(/\n+/g, " ").replace(/([\\*_~`|>#[\]()-])/g, "\\$1");
const answerText = (l: LanternRiddleDoc) => l.answers.map(safe).join("、");

export function closedContainer(): ContainerBuilder {
  const openMs = clock.parseLocal(cfg.openAt);
  return clock.now() < openMs
    ? errorContainer("燈謎大會還沒開始", `${absTime(openMs)} 開始。`, "可以先想兩題拿手的，到時候掛出來考大家。")
    : errorContainer("燈謎大會結束了", "今年的燈籠都收起來了。", "明年元宵再來。");
}

function myStatus(l: LanternRiddleDoc, userId: string): string {
  if (l.authorId === userId) return "你出的";
  if (l.solvedBy.includes(userId)) return "✅ 猜中了";
  const left = cfg.maxGuesses - (l.guesses[userId] ?? 0);
  return left > 0 ? `還能猜 ${left} 次` : "次數用完";
}

export async function panel(client: Client, guildId: string, userId: string, page = 0): Promise<ContainerBuilder> {
  const ms = clock.now();
  if (!rules.isOpenPeriod(ms)) return closedContainer();
  const [open, all, hung] = await Promise.all([
    service.openLanterns(client, guildId),
    service.allLanterns(client, guildId),
    service.hungCount(client, guildId, userId),
  ]);
  const ranks = rules.rank(all);
  const mine = ranks.findIndex((r) => r.userId === userId);
  const pages = Math.max(1, Math.ceil(open.length / PAGE_SIZE));
  const at = Math.min(Math.max(0, page), pages - 1);
  const shown = open.slice(at * PAGE_SIZE, (at + 1) * PAGE_SIZE);
  const limit = rules.hangLimit(ms);

  const container = new ContainerBuilder()
    .setAccentColor(COLOR)
    .addTextDisplayComponents(
      text(
        `# 🏮 燈謎大會\n${relTime(clock.parseLocal(cfg.endAt))} 結束　・　` +
          (mine >= 0 ? `你有 **${ranks[mine].total}** 分，第 ${rules.placeOf(ranks, ranks[mine].total)} 名` : "你還沒有分數") +
          "\n-# 燈謎公開答案後才計分。猜中的人平分；出題的人，約一半人猜中時分數最高",
      ),
    )
    .addSeparatorComponents(divider());

  if (shown.length === 0) {
    container.addTextDisplayComponents(text("現在沒有開著的燈謎，掛一盞考考大家吧。"));
  } else {
    container
      .addTextDisplayComponents(
        text(
          shown
            .map(
              (l) =>
                `**${l.no}.** ${safe(l.question)}\n-# ${authorText(l)}　${relTime(l.closesAt.getTime())}公布答案　${myStatus(l, userId)}`,
            )
            .join("\n"),
        ),
      )
      .addActionRowComponents(
        new ActionRowBuilder<StringSelectMenuBuilder>().addComponents(
          new StringSelectMenuBuilder()
            .setCustomId("lantern_pick")
            .setPlaceholder("選一盞燈來猜")
            .addOptions(shown.map((l) => ({ label: clip(`${l.no}. ${l.question}`, 100), value: String(l.no) }))),
        ),
      );
  }

  const buttons = [
    rules.canHang(ms)
      ? button("lantern_hang", `掛燈謎（${Math.min(hung, limit)}／${limit}）`, "🖌️", ButtonStyle.Danger).setDisabled(hung >= limit)
      : null,
    button("lantern_rank", "排行", "🏆"),
    pages > 1 ? button(`lantern_page_${at - 1}`, "上一頁", "◀️").setDisabled(at === 0) : null,
    pages > 1 ? button(`lantern_page_${at + 1}`, "下一頁", "▶️").setDisabled(at === pages - 1) : null,
  ].filter((b) => b !== null);
  container.addSeparatorComponents(divider()).addActionRowComponents(row(...buttons));
  if (rules.isBonusDay(ms)) {
    container.addTextDisplayComponents(text(`-# 💘 今天是${cfg.bonusDay.name}，可以多掛 ${cfg.bonusDay.extra} 盞`));
  }
  return container;
}

export async function rankContainer(client: Client, guildId: string, userId: string): Promise<ContainerBuilder> {
  const ranks = rules.rank(await service.allLanterns(client, guildId));
  const lines = ranks
    .slice(0, 10)
    .map((r) => `${rules.placeOf(ranks, r.total)}\\. <@${r.userId}>　**${r.total}** 分　猜中 ${r.solved} 盞`);
  const mine = ranks.findIndex((r) => r.userId === userId);
  if (mine >= 10) lines.push(`…\n${rules.placeOf(ranks, ranks[mine].total)}\\. <@${userId}>　**${ranks[mine].total}** 分`);
  return new ContainerBuilder()
    .setAccentColor(COLOR)
    .addTextDisplayComponents(text("# 🏆 燈謎排行"))
    .addSeparatorComponents(divider())
    .addTextDisplayComponents(text(lines.length ? lines.join("\n") : "還沒有燈謎公布答案，所以還沒有分數。"))
    .addActionRowComponents(row(button("lantern_page_0", "回燈謎列表", "🏮")));
}

export function detail(lantern: LanternRiddleDoc, userId: string, note = ""): ContainerBuilder {
  const own = lantern.authorId === userId;
  const solved = lantern.solvedBy.includes(userId);
  const left = cfg.maxGuesses - (lantern.guesses[userId] ?? 0);
  const container = new ContainerBuilder()
    .setAccentColor(solved ? OK_COLOR : COLOR)
    .addTextDisplayComponents(
      text(
        `### 🏮 第 ${lantern.no} 盞\n${safe(lantern.question)}\n` +
          `-# 出題 ${authorText(lantern)}　${relTime(lantern.closesAt.getTime())}公布答案`,
      ),
    );
  if (note) container.addSeparatorComponents(divider()).addTextDisplayComponents(text(note));
  if (own) {
    container.addTextDisplayComponents(
      text(
        `這是你出的。已經有 ${Object.keys(lantern.guesses).length} 人作答，${lantern.solvedBy.length} 人猜中。\n` +
          `-# 滿 ${cfg.authorMinAnswerers} 人作答才有出題分`,
      ),
    );
  }

  const buttons = [button("lantern_page_0", "回燈謎列表", "🏮")];
  if (!own && !solved && left > 0) {
    buttons.unshift(button(`lantern_guess_${lantern.no}`, `猜（剩 ${left} 次）`, "💡", ButtonStyle.Primary));
  }
  if (!own && lantern.authorId) buttons.push(button(`lantern_report_${lantern.no}`, "檢舉", "🚩"));
  return container.addActionRowComponents(row(...buttons));
}

export const goneContainer = () =>
  errorContainer("這盞燈已經收起來了", "答案公布了，或是被下架了。", "用 /燈謎 看還開著的。");

export const reportDeniedText = `❌ 檢舉要${eligibilityText}。\n-# 有問題的題目可以直接告訴管理員`;

function hangFailReason(res: Extract<service.HangResult, { ok: false }>): ContainerBuilder {
  switch (res.reason) {
    case "closed":
      return errorContainer("現在不能掛燈謎", `掛燈謎到 ${absTime(clock.parseLocal(cfg.hangUntil))} 為止。`, "還開著的燈謎可以繼續猜。");
    case "limit":
      return errorContainer("燈籠掛滿了", `每個人最多 ${res.limit} 盞，你已經掛滿了。`, "去猜別人的燈謎也能拿分。");
    case "no_answer":
      return errorContainer("少了題目或答案", "題目和答案都要填，答案要有文字，不能只有標點或表情符號。", "多個答案都算對時，用「、」隔開。");
    case "link":
      return errorContainer("不能放網址", "題目或答案裡有網址或邀請連結。", "拿掉網址再掛一次。");
    case "leaks_answer":
      return errorContainer("題目裡有答案", "題目直接寫出了其中一個答案。", "改一下題目再掛一次。");
  }
}

/** 輸入視窗送出後內容就沒了，附上原文讓玩家複製回去改 */
export function hangFailContainer(
  res: Extract<service.HangResult, { ok: false }>,
  draft: { question: string; answer: string },
): ContainerBuilder {
  const plain = (s: string) => s.replaceAll("`", "'");
  return hangFailReason(res)
    .addSeparatorComponents(divider())
    .addTextDisplayComponents(
      text(`你剛才寫的：\n\`\`\`\n${plain(draft.question)}\n\`\`\`\n\`\`\`\n${plain(draft.answer)}\n\`\`\``),
    );
}

export function guessFailText(reason: Extract<service.GuessResult, { ok: false }>["reason"]): string {
  if (reason === "own") return "❌ 自己出的燈謎不能猜。";
  if (reason === "solved") return "✅ 你已經猜中這盞了。";
  return `❌ 這盞燈每人只能猜 ${cfg.maxGuesses} 次，你用完了。`;
}

export const guessNote = (res: Extract<service.GuessResult, { ok: true }>) =>
  res.correct
    ? "🎉 **猜中了！** 公布答案時計分，先別說出去，越多人猜中你分到的越少。"
    : res.left > 0
      ? `❌ 不對，還能再猜 ${res.left} 次。`
      : "❌ 不對，次數用完了。等公布答案吧。";

export function hangModal(): ModalBuilder {
  return new ModalBuilder()
    .setCustomId("lantern_hangmodal")
    .setTitle("掛一盞燈謎")
    .addComponents(
      new ActionRowBuilder<TextInputBuilder>().addComponents(
        new TextInputBuilder()
          .setCustomId("question")
          .setLabel("謎面（記得寫猜什麼，例如「猜一字」）")
          .setStyle(TextInputStyle.Paragraph)
          .setMinLength(4)
          .setMaxLength(cfg.maxQuestionLength)
          .setRequired(true),
      ),
      new ActionRowBuilder<TextInputBuilder>().addComponents(
        new TextInputBuilder()
          .setCustomId("answer")
          .setLabel("謎底（請用文字；多個都算對時用「、」隔開）")
          .setStyle(TextInputStyle.Short)
          .setMaxLength(cfg.maxAnswerLength)
          .setRequired(true),
      ),
    );
}

export function guessModal(no: number): ModalBuilder {
  return new ModalBuilder()
    .setCustomId(`lantern_guessmodal_${no}`)
    .setTitle(`猜第 ${no} 盞燈謎`)
    .addComponents(
      new ActionRowBuilder<TextInputBuilder>().addComponents(
        new TextInputBuilder()
          .setCustomId("answer")
          .setLabel("你的答案")
          .setStyle(TextInputStyle.Short)
          .setMaxLength(cfg.maxAnswerLength)
          .setRequired(true),
      ),
    );
}

// ── 公告 ───────────────────────────────────────────────
export function lanternMessage(lantern: LanternRiddleDoc): ContainerBuilder {
  const head = `### 🏮 第 ${lantern.no} 盞燈謎\n`;
  if (lantern.status === "removed") {
    return new ContainerBuilder().setAccentColor(ERROR_COLOR).addTextDisplayComponents(text(`${head}這盞燈謎已下架。`));
  }
  const container = new ContainerBuilder().setAccentColor(lantern.status === "closed" ? OK_COLOR : COLOR);
  if (lantern.status === "open") {
    return container
      .addTextDisplayComponents(
        text(`${head}${safe(lantern.question)}\n-# 出題 ${authorText(lantern)}　${relTime(lantern.closesAt.getTime())}公布答案`),
      )
      .addActionRowComponents(row(button(`lantern_view_${lantern.no}`, "我來猜", "💡", ButtonStyle.Primary)));
  }
  const answerers = Object.keys(lantern.guesses).length;
  const score = rules.authorScore(lantern);
  const solvers = lantern.solvedBy.slice(0, 20).map((id) => `<@${id}>`).join(" ");
  const more = lantern.solvedBy.length > 20 ? ` 等 ${lantern.solvedBy.length} 人` : "";
  return container.addTextDisplayComponents(
    text(
      `${head}${safe(lantern.question)}\n謎底：**${answerText(lantern)}**\n` +
        (solvers
          ? `${answerers} 人作答，猜中的人各得 ${rules.solverShare(lantern)} 分：${solvers}${more}`
          : `${answerers} 人作答，沒有人猜中`) +
        `\n-# 出題 ${authorText(lantern)}${score > 0 ? `，得 ${score} 分` : ""}`,
    ),
  );
}

export function openAnnouncement(): ContainerBuilder {
  return new ContainerBuilder()
    .setAccentColor(COLOR)
    .addTextDisplayComponents(text("# 🏮 燈謎大會開始"))
    .addSeparatorComponents(divider())
    .addTextDisplayComponents(
      text(
        [
          `題目由大家出。每人最多掛 ${cfg.maxPerUser} 盞，每盞掛 ${cfg.openHours} 小時後公布答案。`,
          `猜中的人平分 ${cfg.pool} 分；出題的人，約一半人猜中時分數最高，太難太簡單都拿不到。`,
          `掛燈謎到 ${absTime(clock.parseLocal(cfg.hangUntil))}，${absTime(clock.parseLocal(cfg.endAt))} 選出燈謎狀元。`,
          "",
          "用 `/燈謎` 出題或猜題。",
        ].join("\n"),
      ),
    );
}

export function finaleAnnouncement(ranks: readonly rules.LanternRank[]): ContainerBuilder {
  const medals = ["🥇", "🥈", "🥉"];
  const top = ranks.filter((r) => rules.placeOf(ranks, r.total) <= medals.length);
  const lines = top.slice(0, 10).map((r) => `${medals[rules.placeOf(ranks, r.total) - 1]} <@${r.userId}>　**${r.total}** 分　猜中 ${r.solved} 盞`);
  if (top.length > 10) lines.push(`…同分還有 ${top.length - 10} 人`);
  return new ContainerBuilder()
    .setAccentColor(OK_COLOR)
    .addTextDisplayComponents(text("# 🏮 元宵夜：燈謎大會結果"))
    .addSeparatorComponents(divider())
    .addTextDisplayComponents(
      text(lines.length ? `${lines.join("\n")}\n\n第一名獲得稱號「燈謎狀元」，同分都有。` : "今年沒有人得分。"),
    );
}
