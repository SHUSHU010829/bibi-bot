import { DateTime } from "luxon";

import { MessageFlags } from "discord.js";

import { fetchFreeGamesList } from "./gamerpower";
import { fetchAppDetails } from "./steam";
import type { SteamAppData } from "./steam";
import { isAlreadyPushed, markPushed, ensureIndexes } from "./dedupe";
import { buildFreeGameContainer } from "./embed";
import { errMessage } from "../../utils/errorInfo";
import type { Client, SendableChannels } from "discord.js";
import logger = require("../../utils/logger");

/** config/freeGames.json 的 freeGames 區塊 */
export interface FreeGamesConfig {
  enabled?: boolean;
  channelId?: string;
  cronSchedule?: string;
  timezone?: string;
  activeHours?: { startHour?: number; endHour?: number } | null;
  platforms?: Record<string, boolean>;
  apiUrl?: string;
}

const isInActiveHours = (cfg: FreeGamesConfig) => {
  if (!cfg.activeHours) return true;
  const tz = cfg.timezone || "Asia/Taipei";
  const { startHour = 9, endHour = 24 } = cfg.activeHours;
  const hour = DateTime.now().setZone(tz).hour;
  return startHour <= endHour
    ? hour >= startHour && hour < endHour
    : hour >= startHour || hour < endHour;
};

/**
 * Run one pass for a single platform feed (epic | steam | gog).
 *
 * @param {object} opts
 * @param {import("discord.js").Client} opts.client
 * @param {string[]} opts.channelIds
 * @param {object} opts.config
 * @param {string} opts.platform
 * @param {string} [opts.apiUrl]  覆寫 GamerPower API base URL
 * @param {boolean} [opts.dryRun]
 */
export const runFreeGamesJob = async ({
  client,
  channelIds,
  config,
  platform,
  apiUrl,
  dryRun = false,
}: {
  client: Client;
  channelIds: string[];
  config: FreeGamesConfig;
  platform: string;
  apiUrl?: string;
  dryRun?: boolean;
}) => {
  const startedAt = Date.now();
  const stats = { fetched: 0, deduped: 0, pushed: 0, errors: 0 };

  if (!isInActiveHours(config)) {
    logger.debug(`喜加一(${platform})：不在推播時段,跳過`);
    return stats;
  }

  const channels = channelIds.flatMap((id) => {
    const channel = client.channels.cache.get(id) as SendableChannels | undefined;
    if (!channel) logger.error(`喜加一(${platform})：找不到頻道 ${id}`);
    return channel ? [channel] : [];
  });
  if (!dryRun && channels.length === 0) return stats;

  let items;
  try {
    items = await fetchFreeGamesList({ apiUrl, platform });
    stats.fetched = items.length;
  } catch (error) {
    logger.error(
      `喜加一 API 拉取失敗 (${platform}): ${errMessage(error)}`);
    return stats;
  }

  if (items.length === 0) {
    return stats;
  }

  logger.info(`喜加一(${platform})：抓到 ${items.length} 筆`);

  const collection = client.freeGamesCollection;

  for (let i = 0; i < items.length; i++) {
    const item = items[i];

    const already = await isAlreadyPushed(collection, item);
    if (already) {
      stats.deduped += 1;
      continue;
    }

    // 只有 Steam 平台才補抓 appdetails (拿台灣價、繁中名、簡介、header_image)
    let steamData: SteamAppData | null = null;
    if (platform === "steam" && item.appid) {
      steamData = await fetchAppDetails(item.appid);
      // Steam 端可能還沒上架台灣區,沒關係,用 RSS 資料 fallback
    }

    const container = buildFreeGameContainer({ item, steamData });

    if (dryRun) {
      logger.warn(
        `[DRY-RUN] would push free [${platform}] appid=${item.appid} "${item.name}"`
          );
      stats.pushed += 1;
      continue;
    }

    let delivered = 0;
    for (const channel of channels) {
      try {
        await channel.send({
          components: [container],
          flags: MessageFlags.IsComponentsV2,
        });
        delivered += 1;
      } catch (error) {
        stats.errors += 1;
        logger.error(
          `喜加一 推播失敗 [${platform}] appid=${item.appid} channel=${channel.id}: ${errMessage(error)}`
            );
      }
    }
    if (delivered > 0) {
      stats.pushed += 1;
      await markPushed(collection, item);
    }
  }

  const elapsed = ((Date.now() - startedAt) / 1000).toFixed(1);
  logger.info(
    `喜加一(${platform})完成 (${elapsed}s) fetched=${stats.fetched} deduped=${stats.deduped} pushed=${stats.pushed} errors=${stats.errors}`
      );

  return stats;
};

export { ensureIndexes };
