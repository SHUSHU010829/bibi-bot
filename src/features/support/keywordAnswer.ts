// 不用 AI 的備援：依問題裡出現的字找最相關的指令。
import { support } from "../../config";
import type { CommandEntry, Knowledge } from "./knowledge";

// 問句裡幾乎都會出現、對找指令沒有幫助的字
const NOISE =
  /請問|怎麼樣|怎麼|怎樣|如何|可以|什麼|甚麼|為什麼|哪裡|哪個|指令|機器人|逼逼|使用|查看|一下|需要|想要|我要|幫我|知道|告訴|選擇|適合|比較|推薦|我的|有沒有|是不是|能不能|功能|到底|[\s\p{P}\p{S}]/gu;

const MIN_SCORE = 4;
const MAX_RESULTS = 3;

export function bigrams(text: string): Set<string> {
  const out = new Set<string>();
  for (const part of text.toLowerCase().split(NOISE)) {
    for (let i = 0; i + 2 <= part.length; i++) out.add(part.slice(i, i + 2));
  }
  return out;
}

function overlap(question: Set<string>, text: string): number {
  let hits = 0;
  for (const gram of bigrams(text)) if (question.has(gram)) hits++;
  return hits;
}

export interface KeywordResult {
  matches: CommandEntry[];
  renamed: { oldName: string; target: string }[];
}

export function findByKeyword(question: string, knowledge: Knowledge): KeywordResult {
  const text = question.toLowerCase();
  const grams = bigrams(question);
  const scores = new Map<string, number>();
  const add = (path: string, score: number) => scores.set(path, (scores.get(path) || 0) + score);

  for (const topic of support.topics) {
    if (!topic.words.some((word) => text.includes(word))) continue;
    topic.commands.forEach((path, i) => {
      if (knowledge.byPath.has(path)) add(path, 12 - i);
    });
  }

  for (const entry of knowledge.entries) {
    const words = entry.path.toLowerCase().split(" ");
    const named = words.filter((word) => word.length >= 2 && text.includes(word));
    // 子指令名常是「列表」「購買」這種通用字，要連母指令一起出現才算數
    if (named.includes(words[0])) add(entry.path, 10 + 5 * (named.length - 1));
    const related = overlap(grams, `${entry.path} ${entry.description}`);
    if (related) add(entry.path, 2 * related);
  }

  const ranked = [...scores]
    .filter(([, score]) => score >= MIN_SCORE)
    .sort((a, b) => b[1] - a[1] || a[0].length - b[0].length);
  // 分數差太多的只是剛好共用一兩個字，列出來反而干擾
  const floor = (ranked[0]?.[1] || 0) * 0.6;

  return {
    matches: ranked
      .filter(([, score]) => score >= floor)
      .slice(0, MAX_RESULTS)
      .map(([path]) => knowledge.byPath.get(path)!),
    renamed: knowledge.renamed.filter(({ oldName }) => text.includes(oldName)),
  };
}
