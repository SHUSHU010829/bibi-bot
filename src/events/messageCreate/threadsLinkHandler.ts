import { MessageFlags } from "discord.js";

import {
fetchThreadsData,
  extractThreadsUrl,
  circuitOpen,
  recordFailure,
  recordSuccess
} from "../../features/threads/threadsScraper";
import { buildThreadsPreview } from "../../features/threads/threadsPreview";
import { maskHiddenSegments } from "../../utils/hiddenLinks";
import type { Client, Message } from "discord.js";
import logger = require("../../utils/logger");

// ============================================================
// Threads Embed Handler - 支援 Carousel 多圖 + 影片
// 抓取解析在 features/threads/threadsScraper.js、預覽組版在 threadsPreview.js
// （與 /分享 指令共用）
// 被藏起來的連結（<網址> / 防雷 / 程式碼區塊）不做預覽。
// ============================================================

// 主要 handler
async function threadsLinkHandler(client: Client, message: Message) {
  if (message.author.bot) return;

  const threadsUrl = extractThreadsUrl(maskHiddenSegments(message.content));
  if (!threadsUrl) return;

  if (circuitOpen()) return;

  try {
    const { data, reachable, canonicalUrl } = await fetchThreadsData(threadsUrl);
    if (!data) {
      // 只有真的連不上才算進熔斷；頁面拿到但這篇無公開資料（gate 掉）不算，
      // 否則會害正常貼文一起被暫停。此時不 suppressEmbeds，保留 Discord 原生預覽。
      if (!reachable) recordFailure();
      return;
    }
    recordSuccess();

    const container = buildThreadsPreview(data, canonicalUrl);

    // 隱藏原始 embed
    await message.suppressEmbeds(true);

    await message.reply({
      components: [container],
      flags: MessageFlags.IsComponentsV2,
      allowedMentions: { repliedUser: false },
    });
  } catch (error) {
    logger.error(`Threads link handler 發生錯誤：\n${error}`);
  }
}

export = threadsLinkHandler;
