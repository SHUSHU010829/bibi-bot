import { ActionRowBuilder, ButtonBuilder, ButtonStyle, ContainerBuilder } from "discord.js";
import { TOWN_COLOR, text, divider } from "../uiCommon";
import * as gameTitleService from "../../gameTitles/gameTitleService";
import { BOARDS, type Entry, type Standings } from "./rankService";

const SHOWN = 5;
const MEDALS = ["🥇", "🥈", "🥉"];

const lines = (entries: Entry[], unit: string) =>
  entries.length
    ? entries
        .slice(0, SHOWN)
        .map((e, i) => `${MEDALS[i] || "▫️"} <@${e.userId}>　${e.value.toLocaleString()} ${unit}`)
        .join("\n")
    : "-# 本週還沒有人上榜";

export function buildRanks(ownerId: string, standings: Standings): ContainerBuilder {
  const container = new ContainerBuilder()
    .setAccentColor(TOWN_COLOR)
    .addTextDisplayComponents(text("## 🏆 本週排行\n-# 週一結算，第一名拿一週限定稱號。"))
    .addSeparatorComponents(divider());
  for (const board of BOARDS) {
    container.addTextDisplayComponents(
      text(`**${board.name}**　${gameTitleService.label(board.titleId)}\n${lines(standings[board.id], board.unit)}`),
    );
  }
  return container.addActionRowComponents(
    new ActionRowBuilder<ButtonBuilder>().addComponents(
      new ButtonBuilder().setCustomId(`town_${ownerId}_home`).setLabel("回鎮上").setStyle(ButtonStyle.Secondary),
    ),
  );
}

export function buildAward(awarded: { board: (typeof BOARDS)[number]; winners: Entry[] }[]): ContainerBuilder {
  const body = awarded
    .map(
      ({ board, winners }) =>
        `${gameTitleService.label(board.titleId)}：${winners.map((w) => `<@${w.userId}>`).join("、")}（${winners[0].value.toLocaleString()} ${board.unit}）`,
    )
    .join("\n");
  return new ContainerBuilder()
    .setAccentColor(TOWN_COLOR)
    .addTextDisplayComponents(text(`## 🏆 上週逼逼鎮排行\n${body}`));
}
