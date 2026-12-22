// ============================================================
// 每日 99 書單的來源設定（Kobo / Readmoo）
// Muse 送來的 JSON 用 source 欄位分辨（不分大小寫）；沒帶 source 的舊格式一律當成 Kobo。
// ============================================================

const isHttps = (u: string) => {
  try {
    return new URL(u).protocol === "https:";
  } catch {
    return false;
  }
};
const hostOf = (u: string) => new URL(u).hostname.toLowerCase();
const onDomain = (host: string, domain: string) =>
  host === domain || host.endsWith(`.${domain}`);

// 書單是 AI（Muse）整理後貼進頻道的，網址可能寫錯或被亂塞，只收各家自己的網域
/** 一個書單來源的設定。 */
export interface SourceDef {
  key: string;
  label: string;
  collectionProp: string;
  configKey: string | null;
  defaultTemplate: string;
  canFetchWeb: boolean;
  cleanUrl: (u: unknown) => string | null;
  cleanCover: (u: unknown) => string | null;
}

export const SOURCES: Record<string, SourceDef> = {
  kobo: {
    key: "kobo",
    label: "Kobo",
    collectionProp: "kobo99WeeksCollection",
    configKey: null, // 用 kobo99 本身的設定
    defaultTemplate: "📚 {date} 週{weekday} Kobo99選書",
    canFetchWeb: true,
    cleanUrl: (u: unknown) => {
      if (typeof u !== "string" || !isHttps(u)) return null;
      const url = new URL(u);
      if (hostOf(u) !== "www.kobo.com" || !url.pathname.startsWith("/tw/"))
        return null;
      return url.toString();
    },
    cleanCover: (u: unknown) => {
      if (typeof u !== "string" || !isHttps(u)) return null;
      const host = hostOf(u);
      const ok =
        host === "kobo-blog.transforms.svdcdn.com" ||
        onDomain(host, "kobo.com") ||
        onDomain(host, "kobobooks.com");
      return ok ? u : null;
    },
  },
  readmoo: {
    key: "readmoo",
    label: "Readmoo",
    collectionProp: "readmoo99WeeksCollection",
    configKey: "readmoo",
    defaultTemplate: "📚 {date} 週{weekday} Readmoo 99選書",
    canFetchWeb: false,
    cleanUrl: (u: unknown) => {
      if (typeof u !== "string" || !isHttps(u)) return null;
      return onDomain(hostOf(u), "readmoo.com") ? new URL(u).toString() : null;
    },
    cleanCover: (u: unknown) => {
      if (typeof u !== "string" || !isHttps(u)) return null;
      return onDomain(hostOf(u), "readmoo.com") ? u : null;
    },
  },
};

export const DEFAULT_SOURCE = "kobo";

/**
 * "Readmoo" / "readmoo" / " KOBO " → 來源設定；沒帶就是 Kobo；不認得的回 null。
 */
export const resolveSource = (value?: unknown): SourceDef | null => {
  if (value === undefined || value === null || value === "")
    return SOURCES[DEFAULT_SOURCE];
  if (typeof value !== "string") return null;
  return SOURCES[value.trim().toLowerCase() as keyof typeof SOURCES] || null;
};
