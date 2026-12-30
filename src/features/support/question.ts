import type { Message } from "discord.js";

/** 把 Discord 的標記換成看得懂的字；其他人的 ID 不需要、也不該送出去。 */
const readable = (content: string) =>
  content
    .replace(/<@[!&]?\d+>/g, "某人")
    .replace(/<#\d+>/g, "某頻道")
    .replace(/<\/([^:>]+):\d+>/g, "/$1")
    .replace(/<a?:(\w+):\d+>/g, "")
    .replace(/\s+/g, " ")
    .trim();

/**
 * 取出玩家問機器人的問題；沒有直接標記機器人時回 null。
 *
 * 只看訊息文字裡的標記：回覆機器人訊息時 Discord 會自動附帶標記，但那通常是在聊天，
 * 不是在發問；@everyone 也不算。機器人的身分組和本人同名，選單裡很容易點錯，所以一併接受。
 */
export function extractQuestion(message: Message, botId: string): string | null {
  const roleIds = message.guild?.roles.cache.filter((r) => r.tags?.botId === botId).map((r) => r.id) ?? [];
  const own = new RegExp(`<@!?${botId}>${roleIds.map((id) => `|<@&${id}>`).join("")}`, "g");
  const content = message.content || "";
  return content.search(own) === -1 ? null : readable(content.replace(own, " "));
}

interface RawComponent {
  content?: string;
  components?: RawComponent[];
}

const componentText = (c: RawComponent): string[] => [
  ...(c.content ? [c.content] : []),
  ...(c.components || []).flatMap(componentText),
];

/** 票務對話用：機器人自己的訊息文字在元件裡，不在 content。 */
export function messageText(message: Message): string {
  const parts = message.content
    ? [message.content]
    : message.components.flatMap((c) => componentText(c.toJSON() as RawComponent));
  if (message.attachments.size) parts.push(`（附了 ${message.attachments.size} 個檔案）`);
  return readable(parts.join(" "));
}
