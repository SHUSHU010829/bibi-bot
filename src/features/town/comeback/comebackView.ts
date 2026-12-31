// 歸鎮禮的畫面，只有自己看得到；公開說一聲由本人決定。
import { ActionRowBuilder, ButtonBuilder, ButtonStyle, ContainerBuilder, UserSelectMenuBuilder } from "discord.js";
import type { ComebackState, GearKey } from "../../../types/db";
import { EQUIP_SLOTS } from "../../mining/equipDurability";
import * as gameTitleService from "../../gameTitles/gameTitleService";
import { gearLabel } from "../jobs/gearLabels";
import { sortieId } from "../sortie/sortieView";
import { TOWN_COLOR, divider, relTime, text } from "../uiCommon";
import { cfg, deadline } from "./comebackRules";
import type { ComebackStatus, EquipLine } from "./comebackService";

export const COMEBACK_PREFIX = "comeback_";
export const comebackId = (ownerId: string, action: string) => `${COMEBACK_PREFIX}${ownerId}_${action}`;

const button = (id: string, label: string, emoji: string, style = ButtonStyle.Secondary) =>
  new ButtonBuilder().setCustomId(id).setLabel(label).setEmoji(emoji).setStyle(style);
const row = (...buttons: ButtonBuilder[]) => new ActionRowBuilder<ButtonBuilder>().addComponents(...buttons);

const soloText = () => (cfg().soloGear as GearKey[]).map((key) => `${gearLabel(key)} ×1`).join("、");

function equipText(items: EquipLine[]): string {
  if (!items.length) return "身上沒有會磨損的裝備，用基本工具就能出勤。";
  return items
    .map(({ slot, id, durability, max }) => {
      const spec = EQUIP_SLOTS[slot];
      const def = spec.defs()[id] as { name?: string } | undefined;
      return `${spec.emoji} ${def?.name ?? spec.label}　耐久 ${durability}/${max}`;
    })
    .join("\n");
}

const plan = () =>
  [
    "**人人都有：** 身上裝備修滿，加上生命藥水（中）×" + cfg().potions,
    `**第二個出勤日：** 行動力補給 ×${cfg().daySupplies.day2}`,
    `**第三個出勤日：** 行動力補給 ×${cfg().daySupplies.day3}，稱號「${gameTitleService.def(cfg().titleId)!.name}」`,
    `-# 三個出勤日在 ${cfg().windowDays} 天內完成就好，不必連續。`,
  ].join("\n");

/** 「你不在的時候」：改了什麼、裝備還在、選一份禮 */
export function buildIntro(ownerId: string, items: EquipLine[]): ContainerBuilder {
  return new ContainerBuilder()
    .setAccentColor(TOWN_COLOR)
    .addTextDisplayComponents(text(`## 🎒 你不在的時候\n${cfg().changes.map((line) => `- ${line}`).join("\n")}`))
    .addSeparatorComponents(divider())
    .addTextDisplayComponents(text(`**你的裝備還在**\n${equipText(items)}`))
    .addSeparatorComponents(divider())
    .addTextDisplayComponents(text(`**歸鎮禮**\n${plan()}`))
    .addSeparatorComponents(divider())
    .addTextDisplayComponents(
      text(
        `**先選一份，選了就不能換**\n🤝 **敘舊包：** 選一位最近有在玩的朋友，${cfg().windowDays} 天內一起打完一次三棒的接力遠征，兩人各拿行動力補給 ×${cfg().friendSupplies}`,
      ),
    )
    .addActionRowComponents(
      new ActionRowBuilder<UserSelectMenuBuilder>().addComponents(
        new UserSelectMenuBuilder().setCustomId(comebackId(ownerId, "friend")).setPlaceholder("選敘舊包：指名一位朋友"),
      ),
    )
    .addTextDisplayComponents(text(`🎒 **獨行包：** ${soloText()}，馬上拿到`))
    .addActionRowComponents(row(button(comebackId(ownerId, "solo"), "選獨行包", "🎒", ButtonStyle.Primary)));
}

function progress({ state, sortieDays }: ComebackStatus): string {
  const mark = (done: boolean) => (done ? "✅" : "⬜");
  const lines = [
    `${mark(sortieDays >= 1)} 第一個出勤日`,
    `${mark(state.paid.includes("day2"))} 第二個出勤日：行動力補給 ×${cfg().daySupplies.day2}`,
    `${mark(state.paid.includes("day3"))} 第三個出勤日：行動力補給 ×${cfg().daySupplies.day3} 和稱號`,
  ];
  if (state.friend) {
    lines.push(`${mark(state.paid.includes("friend"))} 和 <@${state.friend}> 打完一次接力遠征：各拿行動力補給 ×${cfg().friendSupplies}`);
  }
  lines.push(`-# ${relTime(deadline(state))} 截止。達成後打開 /鎮 就會自動入帳，遠征的禮在結算時發。`);
  return lines.join("\n");
}

export function buildProgress(
  ownerId: string,
  status: ComebackStatus,
  { notice, inClub }: { notice?: string; inClub: boolean },
): ContainerBuilder {
  const { state } = status;
  const container = new ContainerBuilder().setAccentColor(TOWN_COLOR).addTextDisplayComponents(text("## 🎒 歸鎮禮"));
  if (notice) container.addTextDisplayComponents(text(notice));
  container
    .addTextDisplayComponents(text(progress(status)))
    .addActionRowComponents(row(button(sortieId(ownerId, "go"), "現在就去出勤", "🧭", ButtonStyle.Primary)));
  const tell = [
    ...(state.announced ? [] : [button(comebackId(ownerId, "tell"), "在這個頻道說我回來了", "👋")]),
    ...(inClub && !state.guild_told ? [button(comebackId(ownerId, "guild"), "通知公會", "🏛️")] : []),
  ];
  if (tell.length) container.addActionRowComponents(row(...tell));
  return container;
}

export const helloText = (userId: string, state: ComebackState): string =>
  state.friend
    ? `🎒 <@${userId}> 回到逼逼鎮了！想找 <@${state.friend}> 一起跑一趟接力遠征，有空的人也來接一棒。`
    : `🎒 <@${userId}> 回到逼逼鎮了！有遠征缺人的話可以找這位老朋友。`;

/** /鎮 面板上的入口 */
export interface ComebackEntry {
  text: string;
  label: string;
}

export const INVITE_ENTRY: ComebackEntry = {
  text: "🎒 **好久不見！** 看看你不在的時候改了什麼，順便領歸鎮禮。",
  label: "看看並領禮",
};

export const progressEntry = ({ sortieDays, state }: ComebackStatus): ComebackEntry => ({
  text: `🎒 歸鎮禮：出勤日 ${Math.min(sortieDays, 3)}/3，${relTime(deadline(state))} 截止`,
  label: "看歸鎮禮進度",
});
