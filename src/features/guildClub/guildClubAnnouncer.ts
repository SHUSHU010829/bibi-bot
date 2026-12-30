import { MessageFlags } from "discord.js";
import type { Client, SendableChannels } from "discord.js";
import { boss, guildClub } from "../../config";
import * as guildClubView from "./guildClubView";
import { formatBanquetBuff } from "../buff/buffLabels";
import type { GuildClub, GuildClubBanquet } from "../../types/db";

/** handleGuildClubButton 領取週任務後丟進來的 payload */
interface QuestRewardAnnouncement {
  club: Pick<GuildClub, "name" | "guildId">;
  claimed: Array<{ name: string }>;
  totalReward: number;
  leaderId: string;
}
import type { LevelUp } from "./guildClubService";
import { guildChannelId } from "../../features/guildSettings/service";
import logger = require("../../utils/logger");

export async function resolveAnnounceChannel(
  client: Client,
  guildId: string,
): Promise<SendableChannels | null> {
  const channelId = guildChannelId(guildId, "guildClub");
  if (!channelId) return null;
  const ch = await client.channels.fetch(channelId).catch(() => null);
  return ch?.isTextBased?.() ? (ch as SendableChannels) : null;
}

export async function announceLevelUp(
  client: Client,
  levelUp: LevelUp,
): Promise<void> {
  const ch = await resolveAnnounceChannel(client, levelUp.club.guildId);
  if (!ch) return;
  const container = guildClubView.buildLevelUpAnnouncementContainer(levelUp);
  await ch
    .send({
      components: [container],
      flags: MessageFlags.IsComponentsV2,
      allowedMentions: { parse: [] },
    })
    .catch((e: Error) =>
      logger.warn(`[GUILD_CLUB] announceLevelUp 失敗：${e.message}`),
    );
}

export async function announceQuestReward(
  client: Client,
  payload: QuestRewardAnnouncement,
): Promise<void> {
  const ch = await resolveAnnounceChannel(client, payload.club.guildId);
  if (!ch) return;
  const container = guildClubView.buildQuestRewardAnnouncementContainer(payload);
  await ch
    .send({
      components: [container],
      flags: MessageFlags.IsComponentsV2,
      allowedMentions: { parse: [] },
    })
    .catch((e: Error) =>
      logger.warn(`[GUILD_CLUB] announceQuestReward 失敗：${e.message}`),
    );
}

export async function announceLargeDeposit(
  client: Client,
  guildId: string,
  payload: unknown,
): Promise<void> {
  const ch = await resolveAnnounceChannel(client, guildId);
  if (!ch) return;
  // 延遲 require：warehouseView → warehouseService → guildClubService 這條鏈會繞回來
  const warehouseView = require("./warehouse/warehouseView");
  const container = warehouseView.buildLargeDepositAnnouncement(payload);
  await ch
    .send({
      components: [container],
      flags: MessageFlags.IsComponentsV2,
      allowedMentions: { parse: [] },
    })
    .catch((e: Error) =>
      logger.warn(`[GUILD_CLUB] announceLargeDeposit 失敗：${e.message}`),
    );
}

export async function announceBanquetStart(
  client: Client,
  {
    club,
    menu,
    banquet,
    starterTag,
  }: {
    club: Pick<GuildClub, "name" | "guildId">;
    menu?: { name?: string; emoji?: string; durationMs?: number } | null;
    banquet: GuildClubBanquet;
    starterTag: string;
  },
): Promise<void> {
  const ch = await resolveAnnounceChannel(client, club.guildId);
  if (!ch) return;
  const buffStr = (banquet?.buffs || [])
    .map((b) => formatBanquetBuff(b.type, b.value))
    .join("・");
  const durMin = Math.floor((menu?.durationMs || 0) / 60000);
  await ch
    .send({
      content:
        `🍽️ **${club.name}** 召開宴席！\n` +
        `主廚：${starterTag}\n` +
        `菜色：**${menu?.emoji || ""} ${menu?.name || banquet?.menu_id}**\n` +
        `效果：${buffStr}（${durMin} 分鐘，全公會生效）\n` +
        `席至 <t:${Math.floor(banquet.expires_at / 1000)}:R>`,
      allowedMentions: { parse: [] },
    })
    .catch((e: Error) =>
      logger.warn(`[GUILD_CLUB] announceBanquetStart 失敗：${e.message}`),
    );
}
