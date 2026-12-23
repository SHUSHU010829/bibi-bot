// 抓取 Google Maps 連結的 metadata（店名、座標、地址、描述、圖片）。
// 短網址（maps.app.goo.gl / goo.gl/maps）會自動 follow redirect 到完整網址。
// 失敗時回傳 null，不擋住主流程。
//
// 不使用 Google Places API（不需要金鑰），靠 og:title / og:description
// 以及 URL 上的 /maps/place/<name>/@lat,lng 和 !3d/!4d data 區段。


import axios from "axios";
import * as cheerio from "cheerio";
import {
  isGenericPlaceName,
  looksLikeAddress,
} from "../utils/recommendationParser";
import type { RecommendationMapMeta } from "../types/db";
import logger = require("../utils/logger");

const FETCH_TIMEOUT_MS = 8_000;
const MAX_REDIRECTS = 5;
const USER_AGENT =
  "Mozilla/5.0 (compatible; DiscordBot/1.0; +https://discord.com/) Chrome/120 Safari/537.36";

/** 從 URL 本身解析出來的資訊（og meta 不可信時的退路） */
interface UrlPlace {
  placeName?: string;
  lat?: number;
  lng?: number;
}

// 形狀的單一來源在 types/db（Recommendations 文件就是原樣存這個物件）。
export type MapMeta = RecommendationMapMeta;

function safeDecode(s: string): string {
  try {
    return decodeURIComponent(s.replace(/\+/g, " "));
  } catch {
    return s;
  }
}

export function parseUrlPlace(url: string | null | undefined): UrlPlace {
  if (!url) return {};
  const out: UrlPlace = {};

  // /maps/place/<name>/@lat,lng,zoom
  const placeMatch = url.match(/\/maps\/place\/([^/?#]+)/);
  if (placeMatch) {
    out.placeName = safeDecode(placeMatch[1]).trim();
  }
  const atMatch = url.match(/\/@(-?\d+\.\d+),(-?\d+\.\d+)/);
  if (atMatch) {
    out.lat = parseFloat(atMatch[1]);
    out.lng = parseFloat(atMatch[2]);
  }

  // data=!3d<lat>!4d<lng> 通常比 @lat,lng 更準（為地點本身的座標而非地圖中心）
  const dataMatch = url.match(/!3d(-?\d+\.\d+)!4d(-?\d+\.\d+)/);
  if (dataMatch) {
    out.lat = parseFloat(dataMatch[1]);
    out.lng = parseFloat(dataMatch[2]);
  }

  // q=<query> 或 query=<query>
  const queryMatch = url.match(/[?&](?:q|query)=([^&]+)/);
  if (queryMatch && !out.placeName) {
    out.placeName = safeDecode(queryMatch[1]).trim();
  }

  return out;
}

// Google Maps 的 server-side HTML 經常只給通用 title（"Google Maps" / "Google 地圖"），
// 真正的店名是 JS render 進去的。碰到這類通用標題就視為無效。
const GENERIC_TITLES = new Set([
  "google maps",
  "google 地圖",
  "google 地图",
  "google maps - 路線、即時路況、大眾運輸資訊",
  "google マップ",
  "구글 지도",
]);

function isGenericTitle(title: string | null | undefined): boolean {
  if (!title) return true;
  const t = title.trim().toLowerCase();
  if (!t) return true;
  if (GENERIC_TITLES.has(t)) return true;
  // 開頭就是 "google maps" / "google 地圖" 視同通用
  if (/^google\s*(maps?|地圖|地图|マップ|지도)(\s|$|[-—–|·:：])/.test(t)) return true;
  return false;
}

export async function fetchMapMeta(url: string): Promise<MapMeta | null> {
  if (!url || typeof url !== "string") return null;
  try {
    const response = await axios.get(url, {
      timeout: FETCH_TIMEOUT_MS,
      maxRedirects: MAX_REDIRECTS,
      headers: {
        "User-Agent": USER_AGENT,
        "Accept-Language": "zh-TW,zh;q=0.9,en;q=0.8",
        Accept:
          "text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8",
      },
      // 接受 2xx 與 3xx（理論上 axios 已 follow）
      validateStatus: (s) => s >= 200 && s < 400,
    });

    const finalUrl =
      response.request?.res?.responseUrl || response.config?.url || url;
    const html = typeof response.data === "string" ? response.data : "";

    const fromUrl = parseUrlPlace(finalUrl);
    let ogTitle: string | null = null;
    let ogDescription: string | null = null;
    let ogImage: string | null = null;

    if (html) {
      const $ = cheerio.load(html);
      ogTitle =
        $('meta[property="og:title"]').attr("content") ||
        $('meta[name="og:title"]').attr("content") ||
        $('meta[name="title"]').attr("content") ||
        $("title").first().text() ||
        null;
      ogDescription =
        $('meta[property="og:description"]').attr("content") ||
        $('meta[name="og:description"]').attr("content") ||
        $('meta[name="description"]').attr("content") ||
        null;
      ogImage =
        $('meta[property="og:image"]').attr("content") ||
        $('meta[name="og:image"]').attr("content") ||
        null;
    }

    // 通用標題（"Google Maps"）直接忽略，改用 URL 上的 /place/<name>
    const titleFromOg =
      typeof ogTitle === "string" && !isGenericTitle(ogTitle)
        ? ogTitle.trim()
        : null;
    const rawTitle = titleFromOg || fromUrl.placeName || null;

    // 判斷這個「title」實際是什麼：
    // - 通用值 → 全部捨棄
    // - 地址 → 放到 address 欄位，placeName 為 null
    // - 店名 → 放到 placeName
    let placeName: string | null = null;
    let address: string | null = null;
    if (rawTitle) {
      const trimmed = String(rawTitle).slice(0, 200);
      if (isGenericPlaceName(trimmed)) {
        // 連 "Google Maps" / Discord 表情碼之類都過濾
      } else if (looksLikeAddress(trimmed)) {
        address = trimmed.slice(0, 200);
      } else {
        placeName = trimmed.slice(0, 120);
      }
    }

    // og:description 在通用頁也常常是 "Find local businesses..."，過濾掉
    const descFromOg =
      typeof ogDescription === "string" &&
      !/^find local businesses/i.test(ogDescription.trim()) &&
      !/探索當地商家|尋找當地商家/.test(ogDescription)
        ? ogDescription.trim()
        : null;

    const meta: MapMeta = {
      sourceUrl: url,
      finalUrl,
      placeName,
      address,
      description: descFromOg ? descFromOg.slice(0, 500) : null,
      image: ogImage || null,
      lat: Number.isFinite(fromUrl.lat) ? (fromUrl.lat as number) : null,
      lng: Number.isFinite(fromUrl.lng) ? (fromUrl.lng as number) : null,
      fetchedAt: new Date(),
    };

    if (!meta.placeName && !meta.address && !meta.description && meta.lat == null) {
      return null;
    }
    return meta;
  } catch (error) {
    const err = error as {
      response?: { status?: number };
      code?: string;
      message?: string;
    };
    const detail = err.response?.status
      ? `HTTP ${err.response.status}`
      : err.code || err.message;
    logger.warn(`[MapMeta] 抓取失敗 ${url} → ${detail}`);
    return null;
  }
}

export async function fetchMapMetaForUrls(
  urls: string[],
  options: { delayMs?: number } = {},
): Promise<MapMeta[]> {
  if (!Array.isArray(urls) || urls.length === 0) return [];
  const { delayMs = 200 } = options;
  const results: MapMeta[] = [];
  for (let i = 0; i < urls.length; i++) {
    const meta = await fetchMapMeta(urls[i]);
    if (meta) results.push(meta);
    if (i < urls.length - 1 && delayMs > 0) {
      await new Promise((r) => setTimeout(r, delayMs));
    }
  }
  return results;
}

export function formatMapContextForPrompt(
  metas: MapMeta[] | null | undefined,
): string {
  if (!Array.isArray(metas) || metas.length === 0) return "";
  const blocks = metas
    .map((m) => {
      const lines: string[] = [];
      if (m.placeName) lines.push(`可能店名：${m.placeName}`);
      if (m.address) lines.push(`地址：${m.address}`);
      if (m.description) lines.push(`描述：${m.description}`);
      if (m.lat != null && m.lng != null) {
        lines.push(`座標：${m.lat},${m.lng}`);
      }
      return lines.join("\n");
    })
    .filter((b) => b.length > 0);
  return blocks.join("\n---\n");
}
