import * as cheerio from "cheerio";

/** cheerio 的選取結果型別（$(el) 的回傳）。 */
type CheerioEl = ReturnType<cheerio.CheerioAPI>;

const DAY_RE =
  /(\d{1,2})\s*\/\s*(\d{1,2})\s*[（(]?\s*(?:週|周|星期)([一二三四五六日天])\s*[)）]?\s*Kobo\s*99/i;
const HEADING_TAGS = new Set(["h1", "h2", "h3", "h4", "h5", "p"]);
const TITLE_TAGS = new Set(["h1", "h2", "h3", "h4", "h5"]);
const STOP_RE = /^(相關文章|Related articles|延伸閱讀)/i;
const AUTHOR_RE = /^由\s*.+[@＠]\s*(著|譯|編|繪)/;

const clean = (text: unknown) =>
  String(text || "")
    .replace(/\s+/g, " ")
    .trim();

/** 一本書的解析中間態：欄位是邊掃 DOM 邊補上的，所以初始值一律 null。 */
interface RawEntry {
  month: number;
  day: number;
  weekday: string;
  headingTitle: string;
  titleLine: string | null;
  author: string | null;
  publisher: string | null;
  description: string | null;
  cover: string | null;
  twUrl: string | null;
  hkUrl: string | null;
}

/** parseWeeklyPage 回傳的一本書。 */
export interface ParsedBook {
  month: number;
  day: number;
  weekday: string;
  /** 解析不出書名的項目在回傳前就被濾掉了。 */
  title: string;
  author: string | null;
  publisher: string | null;
  description: string | null;
  cover: string | null;
  twUrl: string | null;
  hkUrl: string | null;
}

const pickImage = ($el: CheerioEl) => {
  const raw =
    $el.attr("data-src") ||
    $el.attr("src") ||
    String($el.attr("srcset") || $el.attr("data-srcset") || "")
      .split(",")[0]
      .trim()
      .split(/\s+/)[0];
  if (!raw || !/^https?:\/\//.test(raw)) return null;
  return raw;
};

const splitTitleLine = (line: string) => {
  const m = line.match(/^(.*?》[^由]*?)\s*由\s*(.+)$/);
  if (m) return { title: clean(m[1]), author: clean(m[2]) };
  return { title: clean(line), author: null };
};

/**
 * 解析 Kobo「一週99書單」部落格頁面。
 * 每天一個「12/03 週四 Kobo99選書:」標題，之後依序是封面、書名＋作者、出版社、
 * 港 / 台電子書連結與簡介；同一天可能有兩本（標題會重複出現）。
 */
export const parseWeeklyPage = (html: string): ParsedBook[] => {
  const $ = cheerio.load(html);
  const root = $("article").first().length ? $("article").first() : $("body");
  const nodes = root.find("h1,h2,h3,h4,h5,p,li,em,i,img,a").toArray();

  const entries: RawEntry[] = [];
  let current: RawEntry | null = null;

  for (const node of nodes) {
    const tag = node.name.toLowerCase();
    const $el = $(node);
    const text = clean($el.text());

    if (HEADING_TAGS.has(tag)) {
      const m = text.match(DAY_RE);
      if (m) {
        current = {
          month: Number(m[1]),
          day: Number(m[2]),
          weekday: m[3],
          // String.match 命中時 index 必定存在
          headingTitle: clean(
            text
              .slice((m.index as number) + m[0].length)
              .replace(/^[^《]*/, ""),
          ),
          titleLine: null,
          author: null,
          publisher: null,
          description: null,
          cover: null,
          twUrl: null,
          hkUrl: null,
        };
        entries.push(current);
        continue;
      }
      if (STOP_RE.test(text)) {
        current = null;
        continue;
      }
    }
    if (!current) continue;

    if (tag === "img") {
      current.cover = current.cover || pickImage($el);
      continue;
    }
    if (tag === "a") {
      const href = $el.attr("href") || "";
      const isEbook = /kobo\.com\/[^/]+\/[^/]+\/ebook\//.test(href);
      if (
        /kobo\.com\/hk\//.test(href) ||
        (isEbook && /查看電子書\s*[（(]\s*HK/i.test(text))
      ) {
        current.hkUrl = current.hkUrl || href;
      } else if (isEbook || /^查看電子書$/.test(text)) {
        current.twUrl = current.twUrl || href;
      }
      continue;
    }
    if (!text) continue;

    if (/^出版社\s*[:：]/.test(text)) {
      current.publisher =
        current.publisher || clean(text.replace(/^出版社\s*[:：]/, ""));
      continue;
    }
    if (AUTHOR_RE.test(text)) {
      current.author = current.author || clean(text.replace(/^由\s*/, ""));
      continue;
    }
    if (tag === "em" || tag === "i") continue;
    if (TITLE_TAGS.has(tag) && !current.titleLine) {
      current.titleLine = text;
      continue;
    }
    if (
      (tag === "p" || tag === "li") &&
      !current.description &&
      text.length >= 15 &&
      !/查看電子書/.test(text)
    ) {
      current.description = text;
    }
  }

  return entries
    .map((e) => {
      const fromLine = e.titleLine
        ? splitTitleLine(e.titleLine)
        : { title: null as string | null, author: null as string | null };
      return {
        month: e.month,
        day: e.day,
        weekday: e.weekday,
        title: fromLine.title || e.headingTitle || null,
        author: e.author || fromLine.author,
        publisher: e.publisher,
        description: e.description,
        cover: e.cover,
        twUrl: e.twUrl,
        hkUrl: e.hkUrl,
      };
    })
    .filter((e): e is ParsedBook => !!e.title);
};
