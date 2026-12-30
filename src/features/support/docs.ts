// 網站說明文件是客服回答玩法細節的唯一依據：沒有公開在網站上的設定，模型根本拿不到。
import axios from "axios";

import { support } from "../../config";
import { errMessage } from "../../utils/errorInfo";
import { bigrams, findByKeyword } from "./keywordAnswer";
import { docFor, type Knowledge } from "./knowledge";
import logger = require("../../utils/logger");

const MINUTE_MS = 60_000;

export interface DocPage {
  title: string;
  path: string;
  content: string;
}

interface Section {
  path: string;
  text: string;
  grams: Set<string>;
  titleGrams: Set<string>;
}

let sections: Section[] = [];
let refreshAt = 0;
let loading: Promise<void> | null = null;

/** 依標題切段，太長的頁面才不會整頁塞進提示裡。 */
export function splitPages(pages: DocPage[]): Section[] {
  return pages
    .filter((p) => !support.siteDocs.exclude.includes(p.path))
    .flatMap((page) =>
      page.content
        .split(/^(?=#{1,3} )/m)
        .map((body) => body.trim())
        .filter((body) => body.includes("\n"))
        .map((body) => {
          const heading = body.slice(0, body.indexOf("\n")).replace(/^#+ /, "");
          return {
            path: page.path,
            text: `【${page.title}】\n${body.slice(0, support.siteDocs.maxSectionLength)}`,
            grams: bigrams(body),
            titleGrams: bigrams(`${page.title} ${heading}`),
          };
        }),
    );
}

async function refresh() {
  try {
    const { data } = await axios.get<{ pages: DocPage[] }>(support.siteDocs.url, { timeout: 10_000 });
    sections = splitPages(data.pages);
    refreshAt = Date.now() + support.siteDocs.refreshMinutes * MINUTE_MS;
  } catch (err) {
    // 保留上次讀到的內容；從來沒讀到時，客服只會依指令清單回答
    refreshAt = Date.now() + support.siteDocs.retryMinutes * MINUTE_MS;
    logger.warn(`[Support] 讀不到網站說明文件：${errMessage(err)}`);
  }
}

export async function loadSections(): Promise<Section[]> {
  if (Date.now() >= refreshAt) {
    loading ??= refresh().finally(() => (loading = null));
    await loading;
  }
  return sections;
}

/** 挑出和問題最相關的段落，總長不超過設定的上限。 */
export function pickSections(question: string, knowledge: Knowledge, all: Section[]): string {
  const asked = bigrams(question);
  const relatedPaths = new Set(
    findByKeyword(question, knowledge).matches.map((e) => docFor(e.path)?.url.slice(support.docsBaseUrl.length)),
  );
  // 到處都出現的字沒有鑑別度，越少段落提到的字越重要
  const weights = new Map(
    [...asked].map((gram) => {
      const count = all.filter((s) => s.grams.has(gram)).length;
      return [gram, count ? Math.log(1 + all.length / count) : 0] as const;
    }),
  );
  const score = (s: Section) => {
    let total = 0;
    for (const [gram, weight] of weights) {
      if (s.grams.has(gram)) total += weight;
      if (s.titleGrams.has(gram)) total += weight;
    }
    return total + (relatedPaths.has(s.path) ? support.siteDocs.relatedBonus : 0);
  };

  let left = support.siteDocs.maxPromptLength;
  return all
    .map((s) => ({ s, score: score(s) }))
    .filter((x) => x.score >= support.siteDocs.minScore)
    .sort((a, b) => b.score - a.score)
    .filter(({ s }) => s.text.length <= left && ((left -= s.text.length), true))
    .map(({ s }) => s.text)
    .join("\n\n");
}

export const relevantDocs = async (question: string, knowledge: Knowledge): Promise<string> =>
  pickSections(question, knowledge, await loadSections());
