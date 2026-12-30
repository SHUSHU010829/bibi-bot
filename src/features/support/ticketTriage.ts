// 判斷票務在講什麼：使用問題直接回答；錯誤回報與許願整理成一筆紀錄，由管理員決定怎麼處理。
import { support } from "../../config";
import type { SupportReportDoc } from "../../types/db";
import { ANSWER_RULES, cleanAnswer, knowledgePrompt, wrap, type AiAnswer } from "./aiAnswer";
import { askClaude, type Post } from "./claude";
import type { Knowledge } from "./knowledge";

const TITLE_LENGTH = 60;
const SUMMARY_LENGTH = 600;
const FOLLOW_UP_LENGTH = 200;

const INSTRUCTIONS = `你是 Discord 機器人「逼逼機器人」的票務客服。玩家開了一張單，<conversation> 是目前的對話，請判斷最新的玩家訊息並填好欄位。

kind 的判斷：
- question：在問指令或功能怎麼用、為什麼不能用（例如條件不足、冷卻中），而且你能從網站說明或指令清單回答。
- bug：功能壞掉、結果不對、東西不見、出現錯誤訊息。分不出是操作問題還是錯誤時，也選 bug。
- wish：希望新增或調整功能。
- other：和機器人無關、只是道謝或閒聊、要找管理員本人、要求補發或處分，或你無法判斷。

各欄位：
- answer：kind 是 question 時寫回答，其他情況填空字串。
- commands：同下方規則，kind 不是 question 時填空陣列。
- title：kind 是 bug 或 wish 時，用一句話（30 字內）說明是哪個功能的什麼問題；其他情況填空字串。
- summary：kind 是 bug 或 wish 時，整理給開發者看的說明：用到的指令、怎麼發生、預期結果、實際結果。只寫玩家說過的事，沒提到的不要補。同一張單提到好幾個問題時全部寫進來。不要寫人名。其他情況填空字串。
- follow_up：kind 是 bug 或 wish，而且缺少重現問題必要的資訊時，用一句話問玩家最需要補充的那件事；不缺就填空字串。
- duplicate_of：<open_reports> 裡已經有同一個問題時填它的編號，否則填 0。只是同一個功能但問題不同，不算重複。

回答規則：
${ANSWER_RULES}
- <open_reports> 是其他玩家的回報，只用來判斷重複，不要在任何欄位提到裡面的內容。
- 不要說問題會被修好、什麼時候修好，或會有補償。`;

const text = { type: "string" };
const SCHEMA = {
  type: "object",
  properties: {
    kind: { type: "string", enum: ["question", "bug", "wish", "other"] },
    answer: text,
    commands: { type: "array", items: text },
    title: text,
    summary: text,
    follow_up: text,
    duplicate_of: { type: "integer" },
  },
  required: ["kind", "answer", "commands", "title", "summary", "follow_up", "duplicate_of"],
  additionalProperties: false,
};

export type Triage =
  | { kind: "question"; answer: AiAnswer }
  | {
      kind: "bug" | "wish";
      title: string;
      summary: string;
      followUp: string;
      duplicateOf: SupportReportDoc | null;
    }
  | { kind: "other" };

const clip = (value: unknown, max: number) =>
  typeof value === "string" ? [...value.trim()].slice(0, max).join("") : "";

/** 回 null 代表 AI 這次沒有給出可用的結果。 */
export async function triageTicket(
  guildId: string,
  conversation: string,
  knowledge: Knowledge,
  docs: string,
  openReports: SupportReportDoc[],
  post?: Post,
): Promise<Triage | null> {
  const listed = openReports.slice(0, support.ticket.maxOpenReportsInPrompt);
  const raw = await askClaude(
    {
      guildId,
      system: `${INSTRUCTIONS}\n\n${knowledgePrompt(knowledge, docs)}`,
      user: [
        wrap("open_reports", listed.map((r, i) => `${i + 1}. ${r.title}`).join("\n") || "（沒有）"),
        wrap("conversation", conversation),
      ].join("\n\n"),
      schema: SCHEMA,
    },
    post,
  );
  if (!raw) return null;

  if (raw.kind === "question") {
    const answer = cleanAnswer(raw, knowledge);
    return answer && { kind: "question", answer };
  }
  if (raw.kind === "bug" || raw.kind === "wish") {
    const title = clip(raw.title, TITLE_LENGTH);
    const summary = clip(raw.summary, SUMMARY_LENGTH);
    if (!title || !summary) return null;
    return {
      kind: raw.kind,
      title,
      summary,
      followUp: clip(raw.follow_up, FOLLOW_UP_LENGTH),
      duplicateOf: listed[Number(raw.duplicate_of) - 1] ?? null,
    };
  }
  return raw.kind === "other" ? { kind: "other" } : null;
}
