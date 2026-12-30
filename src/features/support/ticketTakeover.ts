// 管理團隊在票務裡發言過，AI 就永遠不再插話。存進資料庫，重開機或訊息變多都不會忘記。
import { PermissionFlagsBits } from "discord.js";
import type { Client, Message } from "discord.js";

import { suggestion, support } from "../../config";
import { hasRole } from "../../utils/memberRoles";
import { loadPanels } from "../../utils/suggestionPanelsStore";
import type { TicketInfo } from "./ticketChannel";

const DAY_MS = 24 * 60 * 60 * 1000;

async function supportRoleIds(client: Client, guildId: string): Promise<string[]> {
  const { panels } = await loadPanels(client);
  return [
    suggestion.supportRoleId,
    ...Object.values(panels).filter((p) => p.guildId === guildId).map((p) => p.supportRoleId),
  ].filter((id): id is string => !!id);
}

/** 開單人自己就算是管理員，在自己的單裡也當成玩家。 */
export async function isStaffMessage(client: Client, message: Message<true>, ticket: TicketInfo): Promise<boolean> {
  if (message.author.bot || message.system || message.author.id === ticket.ownerId) return false;
  // 重開機後抓回來的舊訊息不帶成員資料
  const member = message.member ?? (await message.guild.members.fetch(message.author.id).catch(() => null));
  if (!member) return false;
  if (member.permissions.has(PermissionFlagsBits.ManageChannels)) return true;
  return (await supportRoleIds(client, message.guildId)).some((id) => hasRole(member, id));
}

export async function markTakenOver(client: Client, guildId: string, channelId: string) {
  const expiresAt = new Date(Date.now() + support.ticket.keepTakeoverDays * DAY_MS);
  await client.supportTakeoversCollection.updateOne(
    { channelId },
    { $set: { guildId, channelId, expiresAt } },
    { upsert: true },
  );
}

export const isTakenOver = async (client: Client, channelId: string): Promise<boolean> =>
  !!(await client.supportTakeoversCollection.findOne({ channelId }));
