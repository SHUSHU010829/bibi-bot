import axios from "axios";
import logger = require("../../utils/logger");

/** Steam appdetails 回應裡用得到的欄位。 */
export interface SteamAppData {
  name?: string;
  header_image?: string;
  short_description?: string;
  price_overview?: { initial_formatted?: string };
}

interface BatchItem {
  appid: number;
  data: SteamAppData | null;
}

const APPDETAILS_URL = "https://store.steampowered.com/api/appdetails";
const DEFAULT_INTERVAL_MS = 800;

const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

/**
 * Fetch Steam appdetails for a single appid in TW region (zh-tw).
 * Returns null when the app is not available in TW or the request fails.
 */
export const fetchAppDetails = async (
  appid: number,
  { fetcher = axios.get }: { fetcher?: typeof axios.get } = {},
): Promise<SteamAppData | null> => {
  try {
    const response = await fetcher(APPDETAILS_URL, {
      params: {
        appids: appid,
        cc: "tw",
        l: "tchinese",
        filters: "basic,price_overview,release_date",
      },
      timeout: 15000,
      headers: {
        "Accept-Language": "zh-TW,zh;q=0.9",
      },
    });

    const entry = response?.data?.[String(appid)];
    if (!entry || entry.success !== true || !entry.data) {
      return null;
    }
    return entry.data;
  } catch (error) {
    logger.error(
      `Steam appdetails ${appid} failed: ${(error as Error).message}`);
    return null;
  }
};

/**
 * Fetch a batch of appids sequentially with a fixed delay between requests
 * to stay below Steam's informal rate limit (~200 req / 5 min).
 *
 * onResult is called for each appid with { appid, data }; data is null on miss.
 */
export const fetchAppDetailsBatch = async (
  appids: number[],
  {
    intervalMs = DEFAULT_INTERVAL_MS,
    onResult,
  }: { intervalMs?: number; onResult?: (item: BatchItem) => void } = {},
) => {
  const results: BatchItem[] = [];
  for (let i = 0; i < appids.length; i++) {
    const appid = appids[i];
    const data = await fetchAppDetails(appid);
    const item = { appid, data };
    results.push(item);
    if (typeof onResult === "function") onResult(item);
    if (i < appids.length - 1) await sleep(intervalMs);
  }
  return results;
};

export const buildStoreUrl = (appid: number) =>
  `https://store.steampowered.com/app/${appid}/?cc=tw`;
