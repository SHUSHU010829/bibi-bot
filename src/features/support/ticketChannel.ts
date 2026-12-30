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

interface ChannelLike {
  type: ChannelType;
  name?: string | null;
  topic?: string | null;
}

/** 任何類型的票務都算，包含不交給 AI 的申訴檢舉。 */
export const isTicketChannel = (channel: ChannelLike): boolean =>
  channel.type === ChannelType.GuildText &&
  (channel.topic === PUBLIC_TICKET_TOPIC || PRIVATE_TICKET_TOPIC.test(channel.topic || ""));

/** 客服要處理的票務；其他頻道與不支援的票務類型回 null。 */
export function parseTicket(channel: ChannelLike): TicketInfo | null {
  if (!isTicketChannel(channel)) return null;
  const owner = PRIVATE_TICKET_TOPIC.exec(channel.topic || "");
  // 前綴有包含關係（「建議」），取最長的才不會認錯
  const [type] = Object.entries(suggestion.types)
    .filter(([, t]) => channel.name?.startsWith(`${t.channelPrefix}-`))
    .sort((a, b) => b[1].channelPrefix.length - a[1].channelPrefix.length);
  if (!type || !isSupportTicketType(type[0])) return null;
  return { typeKey: type[0], ownerId: owner?.[1] ?? null };
}
