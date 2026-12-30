// 從頻道認出「這是不是客服要處理的票務」。票務沒有另外的資料表，類型只寫在頻道名稱前綴。
import { ChannelType } from "discord.js";

import { suggestion, support } from "../../config";

export const PUBLIC_TICKET_TOPIC = "公開討論（匿名）";
const PRIVATE_TICKET_TOPIC = /^建議創建者：(\d+)$/;

export interface TicketInfo {
  typeKey: string;
  /** 公開票務是匿名的，沒有開單人 */
  ownerId: string | null;
}

export const isSupportTicketType = (typeKey: string): boolean => support.ticket.types.includes(typeKey);

export function parseTicket(channel: { type: ChannelType; name?: string | null; topic?: string | null }): TicketInfo | null {
  if (channel.type !== ChannelType.GuildText) return null;
  const owner = PRIVATE_TICKET_TOPIC.exec(channel.topic || "");
  if (!owner && channel.topic !== PUBLIC_TICKET_TOPIC) return null;
  // 前綴有包含關係（「建議」），取最長的才不會認錯
  const [type] = Object.entries(suggestion.types)
    .filter(([, t]) => channel.name?.startsWith(`${t.channelPrefix}-`))
    .sort((a, b) => b[1].channelPrefix.length - a[1].channelPrefix.length);
  if (!type || !isSupportTicketType(type[0])) return null;
  return { typeKey: type[0], ownerId: owner?.[1] ?? null };
}
