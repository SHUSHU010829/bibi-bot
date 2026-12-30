import {
  ActionRowBuilder,
  ButtonBuilder,
  ButtonStyle,
  ContainerBuilder,
  SeparatorBuilder,
  TextDisplayBuilder,
} from "discord.js";
import { catalog, type ModuleDef } from "./catalog";

const text = (content: string) => new TextDisplayBuilder().setContent(content);

export const settingsUrl = (guildId: string) => `${catalog.websiteUrl}/servers/${guildId}`;

function settingsButtonRow(guildId: string) {
  return new ActionRowBuilder<ButtonBuilder>().addComponents(
    new ButtonBuilder()
      .setStyle(ButtonStyle.Link)
      .setLabel("開啟伺服器設定")
      .setEmoji("⚙️")
      .setURL(settingsUrl(guildId)),
  );
}

export function buildModuleDisabledContainer(mod: ModuleDef) {
  const container = new ContainerBuilder()
    .setAccentColor(0xed4245)
    .addTextDisplayComponents(text(`### 🔒 這個伺服器沒有開放${mod.name}`))
    .addSeparatorComponents(new SeparatorBuilder());
  if (mod.homeOnly) {
    return container
      .addTextDisplayComponents(text("這個功能的資料是全機器人共用的，目前只在逼逼機器人的主伺服器開放。"))
      .addTextDisplayComponents(text("-# 用 /help 看這裡可以使用的指令。"));
  }
  return container
    .addTextDisplayComponents(text(`${mod.emoji} **${mod.name}** 目前是關閉的。`))
    .addTextDisplayComponents(text("-# 需要的話，請管理員到網站的伺服器設定頁打開。"));
}

export function buildNotServedContainer() {
  return new ContainerBuilder()
    .setAccentColor(0xed4245)
    .addTextDisplayComponents(text("### 🔒 這個伺服器還沒開放使用逼逼機器人"))
    .addSeparatorComponents(new SeparatorBuilder())
    .addTextDisplayComponents(text("目前只有獲准的伺服器可以使用指令。"))
    .addTextDisplayComponents(text(`-# 想申請的話，請到 ${catalog.websiteUrl} 的社群連結詢問。`));
}

export function buildJoinContainer(guildId: string) {
  const enabled = catalog.modules.filter((m) => m.defaultEnabled && !m.homeOnly);
  const disabled = catalog.modules.filter((m) => !m.defaultEnabled && !m.homeOnly);
  const names = (list: ModuleDef[]) => list.map((m) => `${m.emoji} ${m.name}`).join("・");
  return new ContainerBuilder()
    .setAccentColor(0x00ae86)
    .addTextDisplayComponents(text("# 👋 逼逼機器人來了！\n輸入 `/help` 看指令，`/每日簽到` 領第一筆逼幣。"))
    .addSeparatorComponents(new SeparatorBuilder())
    .addTextDisplayComponents(text(`**已開啟**\n${names(enabled)}`))
    .addTextDisplayComponents(text(`**預設關閉**\n${names(disabled)}`))
    .addSeparatorComponents(new SeparatorBuilder())
    .addTextDisplayComponents(
      text("**管理員請先選公告頻道**\n還沒選之前，機器人不會主動發任何公告。功能開關和通知頻道都在網站上設定。"),
    )
    .addActionRowComponents(settingsButtonRow(guildId))
    .addTextDisplayComponents(text("-# 需要「管理伺服器」權限才能修改設定。"));
}
