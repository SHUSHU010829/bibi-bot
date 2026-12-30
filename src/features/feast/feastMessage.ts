import type { Client } from "discord.js";
import type { FeastDoc } from "../../types/db";
import logger = require("../../utils/logger");
import { v2 } from "../town/uiCommon";
import { buildTable } from "./feastView";

/** 重畫公開的那一桌。訊息被刪掉就算了，不影響宴席。 */
export async function editTable(client: Client, doc: FeastDoc): Promise<void> {
  if (!doc.messageId) return;
  const channel = await client.channels.fetch(doc.channelId).catch(() => null);
  if (!channel?.isTextBased() || !("messages" in channel)) return;
  await channel.messages
    .edit(doc.messageId, { ...v2(buildTable(doc)), allowedMentions: { parse: [] } })
    .catch((e) => logger.warn(`[FEAST] ${doc.feast_id} 更新訊息失敗：${e.message}`));
}
