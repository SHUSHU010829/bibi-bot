import { ButtonStyle } from "discord.js";
import type { Message, TopLevelComponent } from "discord.js";
import type { MessageComponentNode } from "../types/handler";

// 在原訊息的 component JSON 裡找到這顆開關按鈕（可能在 ActionRow 或 Section accessory 內），
// 換掉 label / style，其餘內容原樣送回。
export function repaintToggleButton(message: Message, customId: string, label: string, enabled: boolean) {
  let changed = false;
  const paint = (node: MessageComponentNode | null | undefined) => {
    if (!node || typeof node !== "object") return;
    if (node.type === 2 && node.custom_id === customId) {
      node.label = label;
      node.style = enabled ? ButtonStyle.Success : ButtonStyle.Secondary;
      changed = true;
      return;
    }
    if (Array.isArray(node.components)) node.components.forEach(paint);
    if (node.accessory) paint(node.accessory);
  };
  const components = message.components.map((top) => {
    const json = top.toJSON() as MessageComponentNode;
    paint(json);
    return json;
  }) as unknown as TopLevelComponent[];
  return { changed, components };
}
