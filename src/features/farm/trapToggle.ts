// 農場陷阱的開關按鈕，放在 /背包 農場頁。customId = farmtrap_auto_<ownerId>
import { ButtonBuilder, ButtonStyle } from "discord.js";

export const TRAP_TOGGLE_PREFIX = "farmtrap_auto_";

export const trapToggleLabel = (on: boolean) => (on ? "自動用陷阱：開" : "自動用陷阱：關");

export const trapToggleButton = (ownerId: string, on: boolean) =>
  new ButtonBuilder()
    .setCustomId(`${TRAP_TOGGLE_PREFIX}${ownerId}`)
    .setLabel(trapToggleLabel(on))
    .setEmoji("🪤")
    .setStyle(on ? ButtonStyle.Success : ButtonStyle.Secondary);
