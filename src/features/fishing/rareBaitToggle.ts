// 「自動吃稀有魚餌」開關按鈕，/釣魚 結果與 /背包 共用。customId = fish_bait_auto_<ownerId>
import { ButtonBuilder, ButtonStyle } from "discord.js";

export const FISH_BAIT_AUTO_PREFIX = "fish_bait_auto_";

export function rareBaitToggleLabel(enabled: boolean) {
  return enabled ? "自動吃魚餌：開" : "自動吃魚餌：關";
}

export function rareBaitToggleButton(ownerId: string, enabled: boolean) {
  return new ButtonBuilder()
    .setCustomId(`${FISH_BAIT_AUTO_PREFIX}${ownerId}`)
    .setLabel(rareBaitToggleLabel(enabled))
    .setEmoji("🎏")
    .setStyle(enabled ? ButtonStyle.Success : ButtonStyle.Secondary);
}
