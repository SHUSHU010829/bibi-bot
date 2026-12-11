const axios = require("axios");
const { parseWeeklyPage } = require("./parser");
const { blogUrls, resolveDate } = require("./week");

const HEADERS = {
  "User-Agent":
    "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0 Safari/537.36",
  "Accept-Language": "zh-TW,zh;q=0.9",
  Accept: "text/html,application/xhtml+xml",
};

/**
 * 抓某一期的書單。還沒發布（404 / 解析不到書）回 { status: "not_ready" }，
 * 不丟錯，讓排程繼續重試而不會被 cronRegistry 連續錯誤停掉。
 */
const fetchCycleBooks = async ({ cycle, template, timeoutMs = 15000 }) => {
  const tried = [];
  for (const url of blogUrls(template, cycle)) {
    const res = await axios.get(url, {
      headers: HEADERS,
      timeout: timeoutMs,
      maxRedirects: 3,
      responseType: "text",
      validateStatus: (s) => s < 500,
    });
    tried.push(`${url} → ${res.status}`);
    if (res.status !== 200) continue;

    const books = parseWeeklyPage(res.data)
      .map((b) => ({ ...b, date: resolveDate(cycle, b.month, b.day) }))
      .filter((b) => b.date);
    if (books.length === 0) {
      tried.push(`${url} → 解析不到書`);
      continue;
    }
    return { status: "ok", url, books };
  }
  return { status: "not_ready", tried };
};

module.exports = { fetchCycleBooks };
