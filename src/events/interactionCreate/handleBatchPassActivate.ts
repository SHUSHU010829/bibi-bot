// 從 /背包「通行證」分類點「啟用」連續通行證（同時解鎖連續挖礦與連續釣魚）
// customId: batch_activate_pass_<ownerId>

import { displayNameOf } from "../../utils/memberRoles";
import {
  MessageFlags,
  ContainerBuilder,
  TextDisplayBuilder,
  SeparatorBuilder
} from "discord.js";

import {
  ACTIVATE_BATCH_PASS_PREFIX,
  parseActivateBatchPassId,
  buildBackpackView
} from "../../features/shop/backpackView";
import * as mineService from "../../features/mining/mineService";
import { appendNav } from "../../features/playerStatus/statusNav";
import { deferUpdateSafe } from "../../utils/safeAck";
import { errStack } from "../../utils/errorInfo";
import type { ButtonInteraction, Client } from "discord.js";
import logger = require("../../utils/logger");

async function handleBatchPassActivate(client: Client, interaction: ButtonInteraction) {
  if (!interaction.isButton()) return;
  if (!interaction.customId?.startsWith(ACTIVATE_BATCH_PASS_PREFIX)) return;

  const ownerId = parseActivateBatchPassId(interaction.customId);
  if (interaction.user.id !== ownerId) {
    return interaction.reply({
      content: "❌ 這不是你的背包！",
      flags: MessageFlags.Ephemeral,
    });
  }

  if (!(await deferUpdateSafe(interaction))) return;

  try {
    const result = await mineService.activateBatchPass(client, {
      userId: interaction.user.id,
      guildId: interaction.guildId as string,
    });

    if (!result.ok) {
      const c = new ContainerBuilder().setAccentColor(0xe74c3c);
      if (result.reason === "already_active") {
        c.addTextDisplayComponents(
          new TextDisplayBuilder().setContent("# 🎟️ 通行證已在生效中"),
        )
          .addSeparatorComponents(new SeparatorBuilder())
          .addTextDisplayComponents(
            new TextDisplayBuilder().setContent(
              `目前的連續通行證 <t:${Math.floor(result.expiresAt / 1000)}:R> 才到期，先用完再啟用下一張。`,
            ),
          )
          .addTextDisplayComponents(
            new TextDisplayBuilder().setContent("-# 直接去 `/挖礦` 或 `/釣魚` 按「連續」吧！"),
          );
      } else if (result.reason === "no_pass") {
        c.addTextDisplayComponents(
          new TextDisplayBuilder().setContent("# 🎟️ 沒有連續通行證"),
        )
          .addSeparatorComponents(new SeparatorBuilder())
          .addTextDisplayComponents(
            new TextDisplayBuilder().setContent("你目前沒有可啟用的連續通行證。"),
          )
          .addTextDisplayComponents(
            new TextDisplayBuilder().setContent(
              "-# 可到贊助頁購買，啟用後 1 小時內無視等級連續挖礦與連續釣魚。",
            ),
          );
      } else {
        c.addTextDisplayComponents(
          new TextDisplayBuilder().setContent("# 🔧 啟用失敗"),
        )
          .addSeparatorComponents(new SeparatorBuilder())
          .addTextDisplayComponents(
            new TextDisplayBuilder().setContent("操作衝突，請再試一次。"),
          );
      }
      await interaction.followUp({
        components: [c],
        flags: MessageFlags.IsComponentsV2 | MessageFlags.Ephemeral,
      });
      return;
    }

    const c = new ContainerBuilder()
      .setAccentColor(0x2ecc71)
      .addTextDisplayComponents(
        new TextDisplayBuilder().setContent("# 🎟️ 連續通行證 已啟用"),
      )
      .addSeparatorComponents(new SeparatorBuilder())
      .addTextDisplayComponents(
        new TextDisplayBuilder().setContent(
          `生效到 <t:${Math.floor(result.expiresAt / 1000)}:R>，這段期間無視等級即可連續挖礦與連續釣魚。`,
        ),
      )
      .addTextDisplayComponents(
        new TextDisplayBuilder().setContent(
          `-# 剩餘通行證 ×${result.passesLeft}・連續操作仍照冷卻扣 CD 縮短券，記得備券！`,
        ),
      );

    await interaction.followUp({
      components: [c],
      flags: MessageFlags.IsComponentsV2 | MessageFlags.Ephemeral,
    });

    const view = await buildBackpackView(client, {
      userId: interaction.user.id,
      guildId: interaction.guildId as string,
      member: interaction.member,
      displayName:
        displayNameOf(
        interaction.member,
        interaction.user.displayName || interaction.user.username,
      ),
      category: "pass",
    });
    appendNav(view, interaction.user.id, "backpack");
    await interaction.editReply(view).catch(() => {});
  } catch (err) {
    logger.error(`batch_activate_pass handler:\n${err}\n${errStack(err)}`);
    await interaction
      .followUp({
        content: "🔧 啟用失敗，請呼叫舒舒！",
        flags: MessageFlags.Ephemeral,
      })
      .catch(() => {});
  }
}

// 派發表用：這支 handler 認的 customId 前綴（見 handlers/interactionRouter.ts）。
// 跟上面 gate 的判斷是同一組，改 gate 一定要一起改這裡；漏了的話
// handlers/interactionRouter.coverage.test.ts 會因為「沒有人接這個 customId」而失敗。
const customIdPrefixes = [ACTIVATE_BATCH_PASS_PREFIX] as const;

export = Object.assign(handleBatchPassActivate, { customIdPrefixes });
