const cheerio = require("cheerio");

const DAY_RE =
  /(\d{1,2})\s*\/\s*(\d{1,2})\s*[（(]?\s*(?:週|周|星期)([一二三四五六日天])\s*[)）]?\s*Kobo\s*99/i;
const HEADING_TAGS = new Set(["h1", "h2", "h3", "h4", "h5", "p"]);
const TITLE_TAGS = new Set(["h1", "h2", "h3", "h4", "h5"]);
const STOP_RE = /^(相關文章|Related articles|延伸閱讀)/i;

const clean = (text) => String(text || "").replace(/\s+/g, " ").trim();

const pickImage = ($el) => {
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

const splitTitleLine = (line) => {
  const m = line.match(/^(.*?》[^由]*?)\s*由\s*(.+)$/);
  if (m) return { title: clean(m[1]), author: clean(m[2]) };
  return { title: clean(line), author: null };
};

/**
 * 解析 Kobo「一週99書單」部落格頁面。
 * 每天一個「12/03 週四 Kobo99選書:」標題，之後依序是封面、書名＋作者、出版社、
 * 港 / 台電子書連結與簡介；同一天可能有兩本（標題會重複出現）。
 */
const parseWeeklyPage = (html) => {
  const $ = cheerio.load(html);
  const root = $("article").first().length ? $("article").first() : $("body");
  const nodes = root.find("h1,h2,h3,h4,h5,p,li,img,a").toArray();

  const entries = [];
  let current = null;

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
          headingTitle: clean(text.slice(m.index + m[0].length).replace(/^[^《]*/, "")),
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
      if (/kobo\.com\/tw\/[^/]+\/ebook\//.test(href)) current.twUrl = current.twUrl || href;
      else if (/kobo\.com\/hk\/[^/]+\/ebook\//.test(href)) current.hkUrl = current.hkUrl || href;
      continue;
    }
    if (!text) continue;

    if (/^出版社\s*[:：]/.test(text)) {
      current.publisher = current.publisher || clean(text.replace(/^出版社\s*[:：]/, ""));
      continue;
    }
    if (/^由\s/.test(text) && !current.author) {
      current.author = clean(text.replace(/^由\s*/, ""));
      continue;
    }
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
      const fromLine = e.titleLine ? splitTitleLine(e.titleLine) : { title: null, author: null };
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
    .filter((e) => e.title);
};

module.exports = { parseWeeklyPage };
