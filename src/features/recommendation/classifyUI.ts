import {
  ActionRowBuilder,
  ButtonBuilder,
  ButtonStyle,
  StringSelectMenuBuilder,
  ContainerBuilder,
  TextDisplayBuilder,
  SeparatorBuilder,
} from "discord.js";

import { TYPES, TYPE_DISPLAY } from "../../constants/recommendationCategories";
import type { RecommendationDoc } from "../../types/db";

export function buildClassifyComponents(
  messageId: string,
  currentType?: string,
  disabled = false,
) {
  const select = new StringSelectMenuBuilder()
    .setCustomId(`rec_class_select:${messageId}`)
    .setPlaceholder("重新選擇分類…")
    .setDisabled(disabled)
    .addOptions(
      Object.entries(TYPES).map(([value, { label, emoji }]) => ({
        label,
        value,
        emoji,
        default: value === currentType,
      })),
    );

  const confirm = new ButtonBuilder()
    .setCustomId(`rec_class_confirm:${messageId}`)
    .setLabel(disabled ? "已確認" : "確認分類")
    .setEmoji("✅")
    .setStyle(ButtonStyle.Success)
    .setDisabled(disabled);

  const edit = new ButtonBuilder()
    .setCustomId(`rec_class_edit:${messageId}`)
    .setLabel("編輯資訊")
    .setEmoji("✏️")
    .setStyle(ButtonStyle.Secondary)
    .setDisabled(disabled);

  return [
    new ActionRowBuilder<StringSelectMenuBuilder>().addComponents(select),
    new ActionRowBuilder<ButtonBuilder>().addComponents(confirm, edit),
  ];
}

function buildDocLines(doc: RecommendationDoc) {
  const lines: string[] = [];
  lines.push(`類別：${TYPE_DISPLAY[doc.type] || doc.type}`);
  if (doc.cuisine) lines.push(`料理：${doc.cuisine}`);
  if (doc.area) lines.push(`地區：${doc.area}`);
  if (doc.name) lines.push(`店名：${doc.name}`);
  if (doc.summary) lines.push(`特色：${doc.summary}`);
  return lines.join("\n");
}

export function buildClassifyContainer(doc: RecommendationDoc) {
  return new ContainerBuilder()
    .setAccentColor(0x5865f2)
    .addTextDisplayComponents(
      new TextDisplayBuilder().setContent(
        `# 🤖 我幫你分到這個分類，對嗎？\n${buildDocLines(doc)}`,
      ),
    )
    .addSeparatorComponents(new SeparatorBuilder())
    .addTextDisplayComponents(
      new TextDisplayBuilder().setContent(
        "-# 點選單可改分類、按「編輯資訊」可修改店名／料理／地區／特色，按「確認分類」即可保留",
      ),
    );
}

export function buildConfirmedContainer(doc: RecommendationDoc) {
  return new ContainerBuilder()
    .setAccentColor(0x57f287)
    .addTextDisplayComponents(
      new TextDisplayBuilder().setContent(
        `# ✅ 分類已確認\n${buildDocLines(doc)}`,
      ),
    );
}
