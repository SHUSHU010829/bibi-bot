// 鎮口怪事的公開訊息。公布前只顯示人數，不透露任何人的選擇。
import {
  ActionRowBuilder,
  ButtonBuilder,
  ButtonStyle,
  ContainerBuilder,
  ModalBuilder,
  StringSelectMenuBuilder,
  TextInputBuilder,
  TextInputStyle,
} from "discord.js";
import type { MessageActionRowComponentBuilder } from "discord.js";
import { COIN_EMOJI } from "../../../constants/coin";
import type { GateEventDoc } from "../../../types/db";
import { OK_COLOR, TOWN_COLOR, divider, relTime, text } from "../uiCommon";
import { cfg, choiceLabel, sceneDef, settleScene } from "./gateRules";
import { choicesOf } from "./gateService";

export const GATE_PREFIX = "gate_";
export const gateId = (...parts: (string | number)[]) => `${GATE_PREFIX}${parts.join("_")}`;

const MAX_SELECT = 25;
const NAMES_PER_CHOICE = 3;
const NAMES_PER_PRIZE = 15;

const names = (ids: string[], max: number) =>
  ids.slice(0, max).map((id) => `<@${id}>`).join("、") + (ids.length > max ? ` 等 ${ids.length} 人` : "");

function inputRow(doc: GateEventDoc): ActionRowBuilder<MessageActionRowComponentBuilder> {
  const { options, range } = sceneDef(doc.scene);
  if (options) {
    return new ActionRowBuilder<MessageActionRowComponentBuilder>().addComponents(
      options.map((o, i) =>
        new ButtonBuilder().setCustomId(gateId("pick", doc.event_id, i)).setLabel(o.label).setEmoji(o.emoji).setStyle(ButtonStyle.Secondary),
      ),
    );
  }
  const { min, max } = range!;
  if (max - min + 1 <= MAX_SELECT) {
    return new ActionRowBuilder<MessageActionRowComponentBuilder>().addComponents(
      new StringSelectMenuBuilder()
        .setCustomId(gateId("select", doc.event_id))
        .setPlaceholder("選一個號碼")
        .addOptions(Array.from({ length: max - min + 1 }, (_, i) => ({ label: `${min + i} 號`, value: String(min + i) }))),
    );
  }
  return new ActionRowBuilder<MessageActionRowComponentBuilder>().addComponents(
    new ButtonBuilder().setCustomId(gateId("ask", doc.event_id)).setLabel("寫下數字").setEmoji("✍️").setStyle(ButtonStyle.Primary),
  );
}

export function buildEvent(doc: GateEventDoc): ContainerBuilder {
  const scene = sceneDef(doc.scene);
  return new ContainerBuilder()
    .setAccentColor(TOWN_COLOR)
    .addTextDisplayComponents(text(`## ${scene.emoji} 鎮口怪事：${scene.name}\n${scene.intro}`))
    .addSeparatorComponents(divider())
    .addTextDisplayComponents(text(`**${scene.rule}**\n參加就有 ${cfg().baseReward} 逼幣，沒玩過逼逼鎮也可以。`))
    .addActionRowComponents(inputRow(doc))
    .addTextDisplayComponents(
      text(`👥 **${choicesOf(doc).length}** 人參加\n-# ${relTime(doc.closes_at.getTime())} 公布結果，在那之前可以改，別人看不到你選什麼。`),
    );
}

export function buildNumberModal(doc: GateEventDoc): ModalBuilder {
  const { name, range } = sceneDef(doc.scene);
  const { min, max } = range!;
  return new ModalBuilder()
    .setCustomId(gateId("number", doc.event_id))
    .setTitle(name)
    .addComponents(
      new ActionRowBuilder<TextInputBuilder>().addComponents(
        new TextInputBuilder()
          .setCustomId("number_value")
          .setLabel(`${min} 到 ${max} 的整數`)
          .setStyle(TextInputStyle.Short)
          .setMaxLength(String(max).length)
          .setRequired(true),
      ),
    );
}

const groupBy = (entries: [string, number][]): [number, string[]][] => {
  const groups = new Map<number, string[]>();
  for (const [id, value] of entries) groups.set(value, [...(groups.get(value) ?? []), id]);
  return [...groups];
};

/** 只留放得下的整行，不把標記切成半截 */
function fit(lines: string[], max: number): string {
  let used = 0;
  return lines.filter((line) => (used += line.length + 1) <= max).join("\n");
}

export function buildResult(doc: GateEventDoc): ContainerBuilder {
  const scene = sceneDef(doc.scene);
  const choices = choicesOf(doc);
  const newFaces = doc.new_faces ?? [];
  const { story } = settleScene(doc.scene, choices);
  const container = new ContainerBuilder()
    .setAccentColor(OK_COLOR)
    .addTextDisplayComponents(text(`## ${scene.emoji} 鎮口怪事：${scene.name}\n${story}`));
  if (choices.length) {
    const picked = groupBy(choices)
      .sort((a, b) => a[0] - b[0])
      .map(([value, ids]) => `${choiceLabel(doc.scene, value)}（${ids.length}）：${names(ids, NAMES_PER_CHOICE)}`);
    const prizes = groupBy(doc.payouts!.map((p) => [p.userId, p.amount]))
      .sort((a, b) => b[0] - a[0])
      .map(([amount, ids]) => `${COIN_EMOJI} **${amount}**：${names(ids, NAMES_PER_PRIZE)}`);
    container
      .addSeparatorComponents(divider())
      .addTextDisplayComponents(text(`**大家的選擇**\n${fit(picked, 1800)}`))
      .addTextDisplayComponents(text(`**獎勵**\n${fit(prizes, 1500)}`));
  }
  if (newFaces.length) {
    container.addTextDisplayComponents(
      text(`👋 今晚有新面孔 ${names(newFaces, NAMES_PER_CHOICE)}，大家這次的參加次數都算 ${cfg().newFace.countMult} 次！`),
    );
  }
  return container
    .addActionRowComponents(
      new ActionRowBuilder<ButtonBuilder>().addComponents(
        new ButtonBuilder().setCustomId(gateId("enter")).setLabel("進鎮逛逛").setEmoji("🏘️").setStyle(ButtonStyle.Primary),
      ),
    )
    .addTextDisplayComponents(text(`-# 參加滿 ${cfg().titleCount} 次可以拿到稱號。`));
}
