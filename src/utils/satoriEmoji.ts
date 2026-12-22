import axios from "axios";

/**
 * Satori 不會 render emoji glyph（NotoSansTC / SpaceMono 都沒有），
 * 用 satori 的 loadAdditionalAsset hook 從 twemoji jsDelivr CDN 抓 SVG 補上。
 *
 * 結果在記憶體 LRU 風格快取，同一個 emoji 不會重複下載。
 */

const CACHE = new Map<string, string>();
const MAX_CACHE = 256;

// 這個抓取是算圖的 critical path：cardRenderer 整張卡只有 RENDER_TIMEOUT_MS
// 的預算，所以 timeout 必須明顯小於它，否則 CDN 一慢就整張卡逾時、fallback 成
// 純文字（玩家看到的現象是「圖突然不見」）。
const FETCH_TIMEOUT_MS = 1200;

// 失敗也要記下來：沒有負快取的話，CDN 不健康期間每一次算圖都會重打一輪，
// 每張卡都固定付一次 timeout。短 TTL 讓 CDN 恢復後能自己回到有圖狀態。
const FAILURE_TTL_MS = 60 * 1000;
const FAILURES = new Map<string, number>();

function toCodePoint(emoji: string) {
  // 規範化：去掉 VS-16 (FE0F) 與 ZWJ 序列裡的 FE0F，避免找不到檔
  const codes: string[] = [];
  for (const ch of emoji) {
    const cp = ch.codePointAt(0);
    if (cp === undefined || cp === 0xfe0f) continue;
    codes.push(cp.toString(16));
  }
  return codes.join("-");
}

async function fetchTwemojiSvg(emoji: string) {
  if (CACHE.has(emoji)) return CACHE.get(emoji);

  const failedAt = FAILURES.get(emoji);
  if (failedAt !== undefined) {
    if (Date.now() - failedAt < FAILURE_TTL_MS) return null;
    FAILURES.delete(emoji);
  }

  const code = toCodePoint(emoji);
  if (!code) return null;

  const url = `https://cdn.jsdelivr.net/gh/twitter/twemoji@14.0.2/assets/svg/${code}.svg`;
  try {
    const res = await axios.get(url, {
      responseType: "arraybuffer",
      timeout: FETCH_TIMEOUT_MS,
    });
    const svg = Buffer.from(res.data).toString("utf8");
    const dataUri = `data:image/svg+xml;base64,${Buffer.from(svg).toString("base64")}`;

    if (CACHE.size >= MAX_CACHE) {
      const firstKey = CACHE.keys().next().value;
      if (firstKey !== undefined) CACHE.delete(firstKey);
    }
    CACHE.set(emoji, dataUri);
    FAILURES.delete(emoji);
    return dataUri;
  } catch (e) {
    if (FAILURES.size >= MAX_CACHE) {
      const firstFailed = FAILURES.keys().next().value;
      if (firstFailed !== undefined) FAILURES.delete(firstFailed);
    }
    FAILURES.set(emoji, Date.now());
    return null;
  }
}

/**
 * 直接傳給 satori options.loadAdditionalAsset。
 * Satori 把 emoji segment 抓出來餵給這個 callback，回傳 data URI 它就會 render。
 */
async function loadAdditionalAsset(code: string, segment: string) {
  if (code === "emoji") {
    return (await fetchTwemojiSvg(segment)) || segment;
  }
  return segment;
}

export { loadAdditionalAsset, fetchTwemojiSvg };