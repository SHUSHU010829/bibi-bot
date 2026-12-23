import { ChannelType } from "discord.js";
import type { TextChannel } from "discord.js";

import type { WeekWindow } from "./weekWindow";
import logger = require("../../utils/logger");

export const findThreadByName = async (channel: TextChannel, name: string) => {
  const active = await channel.threads.fetchActive().catch(() => null);
  const hit = active?.threads?.find((t) => t.name === name);
  if (hit) return { thread: hit, archived: false };

  const archived = await channel.threads
    .fetchArchived({ limit: 100 })
    .catch(() => null);
  const archivedHit = archived?.threads?.find((t) => t.name === name);
  if (archivedHit) return { thread: archivedHit, archived: true };

  return null;
};

export const getOrCreateWeeklyThread = async (
  channel: TextChannel | null | undefined,
  win: WeekWindow,
  opts: { autoArchiveMinutes?: number; reason?: string } = {},
) => {
  if (!channel) return null;
  const name = win.label;
  const existing = await findThreadByName(channel, name);
  if (existing) {
    if (existing.archived) {
      await existing.thread.setArchived(false).catch(() => {});
    }
    return existing.thread;
  }
  try {
    const thread = await channel.threads.create({
      name,
      type: ChannelType.PublicThread,
      autoArchiveDuration: opts.autoArchiveMinutes || 10080,
      reason: opts.reason || "weekly schedule auto-thread",
    });
    logger.info(`[WEEKLY] 建立討論串「${name}」(${thread.id})`);
    return thread;
  } catch (err) {
    logger.error(`建立周表討論串失敗 name=${name}: ${(err as Error).message}`);
    return null;
  }
};
