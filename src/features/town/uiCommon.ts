import {
  ContainerBuilder,
  TextDisplayBuilder,
  SeparatorBuilder,
  MessageFlags,
} from "discord.js";

export const TOWN_COLOR = 0x8b5e3c;
export const ERROR_COLOR = 0xed4245;
export const OK_COLOR = 0x57f287;

export const text = (content: string) => new TextDisplayBuilder().setContent(content);
export const divider = () => new SeparatorBuilder();

export const relTime = (ms: number) => `<t:${Math.floor(ms / 1000)}:R>`;

/** 失敗訊息固定三段：出了什麼事、差多少、怎麼辦 */
export function errorContainer(title: string, detail: string, hint: string): ContainerBuilder {
  return new ContainerBuilder()
    .setAccentColor(ERROR_COLOR)
    .addTextDisplayComponents(text(`### ❌ ${title}`))
    .addSeparatorComponents(divider())
    .addTextDisplayComponents(text(`${detail}\n-# ${hint}`));
}

export const notOpenContainer = () =>
  errorContainer("逼逼鎮還沒開放", "新版玩法還在測試中。", "開放時會另外公告，現在的指令照常使用。");

export const v2 = (...components: ContainerBuilder[]) => ({
  components,
  flags: MessageFlags.IsComponentsV2 as const,
});

export const v2Ephemeral = (...components: ContainerBuilder[]) => ({
  components,
  flags: MessageFlags.IsComponentsV2 | MessageFlags.Ephemeral,
});
