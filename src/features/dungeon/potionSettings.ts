// 自動生命藥水設定的入口按鈕，/地下城 面板與 /背包 共用。customId = raid_settings_<ownerId>[_<theme>]
import { ButtonBuilder, ButtonStyle } from "discord.js";

export const RAID_SETTINGS_PREFIX = "raid_settings_";

export function potionSettingsButton(ownerId: string, themeId?: string) {
  return new ButtonBuilder()
    .setCustomId(`${RAID_SETTINGS_PREFIX}${ownerId}${themeId ? `_${themeId}` : ""}`)
    .setLabel("⚙️ 設定")
    .setStyle(ButtonStyle.Secondary);
}
