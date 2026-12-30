// 網站說明文件是客服回答玩法細節的唯一依據：沒有公開在網站上的設定，模型根本拿不到。
import axios from "axios";

import { support } from "../../config";
import { errMessage } from "../../utils/errorInfo";
import { bigrams, findByKeyword } from "./keywordAnswer";
import { docFor, supportDocs, type Knowledge } from "./knowledge";
import { clip } from "./text";
import { isTownLive, townOpenAt } from "../town/access";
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
let loadedAt = -Infinity;
let loadFailed = false;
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
            text: `【${page.title}】\n${clip(body, support.siteDocs.maxSectionLength)}`,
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
    loadFailed = false;
  } catch (err) {
    // 保留上次讀到的內容；從來沒讀到時，客服只會依指令清單回答
    loadFailed = true;
    logger.warn(`[Support] 讀不到網站說明文件：${errMessage(err)}`);
  }
  loadedAt = Date.now();
}

/** 網站在開鎮後才換成新說明，剛開鎮的這段時間要勤勞一點重讀，否則會拿舊玩法回答好幾個小時。 */
export function docsMaxAgeMs(failed: boolean, now = Date.now()): number {
  if (failed) return support.siteDocs.retryMinutes * MINUTE_MS;
  const openAt = townOpenAt();
  const justOpened = isTownLive() && openAt !== null && now - openAt < support.town.refreshHours * 60 * MINUTE_MS;
  return (justOpened ? support.town.refreshMinutes : support.siteDocs.refreshMinutes) * MINUTE_MS;
}

export async function loadSections(): Promise<Section[]> {
  if (Date.now() - loadedAt >= docsMaxAgeMs(loadFailed)) {
    loading ??= refresh().finally(() => (loading = null));
    await loading;
  }
  return sections;
}

/** 這個伺服器沒有的功能，說明頁也不給，免得把玩家指到不存在的指令。 */
export function isPageAvailable(path: string, knowledge: Knowledge): boolean {
  if (!knowledge.home && support.siteDocs.homeOnly.some((p) => path === p || path.startsWith(`${p}/`))) return false;
  // 子頁沒有自己的設定時，跟著最近的上層頁面
  const [owner] = supportDocs()
    .filter((d) => path === d.path || path.startsWith(`${d.path}/`))
    .sort((a, b) => b.path.length - a.path.length);
  return !owner || owner.commands.some((c) => knowledge.byPath.has(c) || knowledge.replaced.includes(c));
}

/** 挑出和問題最相關的段落，總長不超過設定的上限。 */
export function pickSections(question: string, knowledge: Knowledge, everything: Section[]): string {
  const all = everything.filter((s) => isPageAvailable(s.path, knowledge));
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
