// 從 /背包 探險道具區點「使用 1 張」藏寶圖
// customId: use_treasure_map_<ownerId>

import { displayNameOf } from "../../utils/memberRoles";
import {
  MessageFlags,
  ContainerBuilder,
  TextDisplayBuilder,
  SeparatorBuilder
} from "discord.js";

import {
  USE_TREASURE_MAP_PREFIX,
  parseUseTreasureMapId,
  buildBackpackView
} from "../../features/shop/backpackView";
import * as treasureMapService from "../../features/treasure/treasureMapService";
import { appendNav } from "../../features/playerStatus/statusNav";
import { deferUpdateSafe } from "../../utils/safeAck";
import { errStack } from "../../utils/errorInfo";
import type { ButtonInteraction, Client } from "discord.js";
import logger = require("../../utils/logger");

async function handleUseTreasureMap(client: Client, interaction: ButtonInteraction) {
  if (!interaction.isButton()) return;
  if (!interaction.customId?.startsWith(USE_TREASURE_MAP_PREFIX)) return;

  const ownerId = parseUseTreasureMapId(interaction.customId);
  if (interaction.user.id !== ownerId) {
    return interaction.reply({
      content: "❌ 這不是你的背包！",
      flags: MessageFlags.Ephemeral,
    });
  }

  if (!(await deferUpdateSafe(interaction))) return;

  try {
    const result = await treasureMapService.useMap(client, {
      userId: interaction.user.id,
      guildId: interaction.guildId as string,
      username: interaction.user.username,
      member: interaction.member,
    });

    if (!result.ok) {
      if (result.reason === "no_map") {
        await interaction.followUp({
          content: `❌ 你沒有完整的藏寶圖（碎片：${result.fragments || 0} / 6）。集滿到工坊「合成」分頁打造。`,
          flags: MessageFlags.Ephemeral,
        });
      } else {
        await interaction.followUp({
          content: "🔧 使用失敗，請稍後再試。",
          flags: MessageFlags.Ephemeral,
        });
      }
      return;
    }

    const { event, lines, mapsAfter } = result;
    const accent = event.id === "treasure_chest"
      ? 0xf1c40f
      : event.id === "mimic"
        ? 0xc0392b
        : event.id === "stamina_potion"
          ? 0x2ecc71
          : 0x95a5a6;
    const c = new ContainerBuilder()
      .setAccentColor(accent)
      .addTextDisplayComponents(
        new TextDisplayBuilder().setContent(`# ${event.emoji || "🗺️"} ${event.name}`),
      )
      .addSeparatorComponents(new SeparatorBuilder())
      .addTextDisplayComponents(new TextDisplayBuilder().setContent(event.text || ""))
      .addTextDisplayComponents(
        new TextDisplayBuilder().setContent(lines.join("\n") || "-# （無獎勵）"),
      )
      .addTextDisplayComponents(
        new TextDisplayBuilder().setContent(`-# 你還有 **${mapsAfter}** 張藏寶圖`),
      );

    await interaction.followUp({
      components: [c],
      flags: MessageFlags.IsComponentsV2 | MessageFlags.Ephemeral,
    });

    // 主訊息（背包）重抓 → 反映扣掉的藏寶圖
    const view = await buildBackpackView(client, {
      userId: interaction.user.id,
      guildId: interaction.guildId as string,
      member: interaction.member,
      displayName:
        displayNameOf(
        interaction.member,
        interaction.user.displayName || interaction.user.username,
      ),
      category: "explore",
    });
    appendNav(view, interaction.user.id, "backpack");
    await interaction.editReply(view).catch(() => {});
  } catch (err) {
    logger.error(`use_treasure_map handler:\n${err}\n${errStack(err)}`);
    await interaction.followUp({
      content: "🔧 使用失敗，請呼叫舒舒！",
      flags: MessageFlags.Ephemeral,
    }).catch(() => {});
  }
}

// 派發表用：這支 handler 認的 customId 前綴（見 handlers/interactionRouter.ts）。
// 跟上面 gate 的判斷是同一組，改 gate 一定要一起改這裡；漏了的話
// handlers/interactionRouter.coverage.test.ts 會因為「沒有人接這個 customId」而失敗。
const customIdPrefixes = [USE_TREASURE_MAP_PREFIX] as const;

export = Object.assign(handleUseTreasureMap, { customIdPrefixes });
