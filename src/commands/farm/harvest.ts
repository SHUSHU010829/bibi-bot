import {
  SlashCommandBuilder,
  ContainerBuilder,
  TextDisplayBuilder,
  SeparatorBuilder,
  ActionRowBuilder,
  ButtonBuilder,
  ButtonStyle,
  MessageFlags,
  InteractionContextType,
} from "discord.js";

import { farming } from "../../config";
import farmService = require("../../features/farm/farmService");
import { bagStatusLine } from "../../features/mining/bagStatus";
import { buildHarvestAllContainer } from "../../features/farm/farmView";
import reminder = require("../../features/notify/cooldownReminderService");
import applyQuestHooks = require("../../features/quests/applyQuestHooks");
import farmHarvestQuestHooks = require("../../features/quests/farmQuestHooks");
import {
  sendFarmAnnouncement,
  buildHarvestAnnouncement,
} from "../../features/farm/farmAnnouncer";
import type { ChatInputCommandInteraction, Client, SendableChannels } from "discord.js";
import { reportLines, type TrapReport } from "../../features/farm/trapTiers";
import type { BibiCommand } from "../../types/command";
import { errStack } from "../../utils/errorInfo";
import logger = require("../../utils/logger");

// config 的查表物件在 JSON 推論下是逐鍵的字面值型別，但這些 key 來自玩家輸入與 DB
// 欄位，所以查表時統一當 Record 看（不放寬 config 自己的型別）。
const cropDefs = (farming?.crops || {}) as Record<
  string,
  Partial<NonNullable<typeof farming.crops>[keyof NonNullable<typeof farming.crops>]>
>;
const fertilizerDefs = (farming?.fertilizers || {}) as Record<
  string,
  Partial<NonNullable<typeof farming.fertilizers>[keyof NonNullable<typeof farming.fertilizers>]>
>;

function errorContainer(title: string, body: string, hint?: string, trap?: TrapReport) {
  return new ContainerBuilder()
    .setAccentColor(0xe74c3c)
    .addTextDisplayComponents(new TextDisplayBuilder().setContent(`# ${title}`))
    .addSeparatorComponents(new SeparatorBuilder())
    .addTextDisplayComponents(new TextDisplayBuilder().setContent([body, ...reportLines(trap)].join("\n")))
    .addTextDisplayComponents(new TextDisplayBuilder().setContent(`-# ${hint}`));
}

// /農場 收成（免填地塊）：收成所有成熟地塊。與面板「一鍵收成」按鈕共用呈現與 side effects。
async function harvestAll(client: Client, interaction: ChatInputCommandInteraction) {
  const userId = interaction.user.id;
  const guildId = interaction.guildId as string;
  const result = await farmService.harvestAllCrops(client, {
    userId,
    guildId,
    username: interaction.user.username,
    member: interaction.member,
  });

  if (!result.ok) {
    if (result.reason === "disabled") return interaction.editReply("🔧 農場系統尚未啟動！");
    if (result.reason === "no_ready_plot") {
      return interaction.editReply({
        components: [errorContainer(
          "🌱 沒有可收成的地塊",
          "目前沒有任何成熟的作物。",
          "用 `/農場 查看` 看看成長進度，或先 `/農場` 種點什麼",
          result.trap,
        )],
        flags: MessageFlags.IsComponentsV2,
      });
    }
    if (result.reason === "veggie_bag_full" && result.bagFull) {
      const bf = result.bagFull;
      return interaction.editReply({
        components: [errorContainer(
          "🥬 菜籃滿了，收不下！",
          `**目前菜籃**：${bf.used} / ${bf.cap} 個（已滿）\n先賣掉一些菜，再回來一鍵收成。`,
          "到 `/背包` →「🌾 農場」賣菜，或 `/商店` 買背包擴充（一次擴礦石袋／魚袋／菜籃 各 +5）",
          result.trap,
        )],
        flags: MessageFlags.IsComponentsV2,
      });
    }
    return interaction.editReply("🔧 收成失敗，請稍後再試。");
  }

  const container = buildHarvestAllContainer({
    results: result.results,
    bagFull: result.bagFull,
    userId,
    xpGained: result.xpGained,
    trap: result.trap,
  });
  await interaction.editReply({
    components: [container],
    flags: MessageFlags.IsComponentsV2,
  });

  for (const r of result.results) {
    const note = buildHarvestAnnouncement({ user: interaction.user, result: r });
    if (note) {
      sendFarmAnnouncement(client, interaction.guildId as string, interaction.channel as SendableChannels | null, note).catch(() => {});
    }
  }

  const nextReadyAt = await farmService.getNextReadyAt(client, userId, guildId);
  reminder.refreshIfEnabled(client, {
    userId,
    guildId,
    type: "farm",
    readyAt: nextReadyAt,
  }).catch(() => {});

  const hooks = result.results.flatMap((r) => farmHarvestQuestHooks(r));
  await applyQuestHooks(
    client,
    {
      interaction,
      user: interaction.user,
      userId,
      guildId,
      member: interaction.member,
      username: interaction.user.username,
    },
    hooks,
  ).catch(() => {});
}

const command: BibiCommand = {
  data: new SlashCommandBuilder()
    .setName("收成")
    .setDescription("收成成熟的作物 🌟（不填地塊＝一鍵收成全部）")
    .setContexts(InteractionContextType.Guild)
    .addIntegerOption((o) =>
      o
        .setName("地塊")
        .setDescription("地塊編號（1 起算）；不填＝收成所有成熟地塊")
        .setRequired(false)
        .setMinValue(1)
        .setMaxValue(farming?.maxPlots || 8),
    ),

  subcommandOnly: true,

  run: async (client, interaction) => {
    await interaction.deferReply();
    try {
      // 不填地塊 → 一鍵收成所有成熟地塊（與農場面板「一鍵收成」共用呈現）
      const plotArg = interaction.options.getInteger("地塊");
      if (plotArg == null) {
        return harvestAll(client, interaction);
      }

      const plotIndex = plotArg - 1;
      const result = await farmService.harvestCrop(client, {
        userId: interaction.user.id,
        guildId: interaction.guildId as string,
        username: interaction.user.username,
        member: interaction.member,
        plotIndex,
      });

      if (!result.ok) {
        if (result.reason === "disabled") return interaction.editReply("🔧 農場系統尚未啟動！");
        if (result.reason === "empty_plot") {
          const emptyContainer = new ContainerBuilder()
            .setAccentColor(0xe74c3c)
            .addTextDisplayComponents(new TextDisplayBuilder().setContent("# ❌ 空地塊"))
            .addSeparatorComponents(new SeparatorBuilder())
            .addTextDisplayComponents(
              new TextDisplayBuilder().setContent(`地塊 ${plotIndex + 1} 沒有種任何東西。`),
            )
            .addActionRowComponents(
              new ActionRowBuilder<ButtonBuilder>().addComponents(
                new ButtonBuilder()
                  .setCustomId(`farm_view_${interaction.user.id}`)
                  .setLabel("去農場")
                  .setEmoji("🌾")
                  .setStyle(ButtonStyle.Primary),
              ),
            );
          return interaction.editReply({
            components: [emptyContainer],
            flags: MessageFlags.IsComponentsV2,
          });
        }
        if (result.reason === "rotted") {
          const def = cropDefs[result.crop] || {};
          return interaction.editReply({
            components: [errorContainer(
              "🥀 作物已枯萎",
              `${def.emoji || ""} **${def.name || result.crop}** 已超過保鮮期，地塊已清空。`,
              "下次成熟後盡快收成！",
              result.trap,
            )],
            flags: MessageFlags.IsComponentsV2,
          });
        }
        if (result.reason === "under_raid") {
          const raid = result.plot.raid;
          return interaction.editReply({
            components: [errorContainer(
              "⚔️ 地塊被入侵！",
              `**${raid?.monsterEmoji || "👾"} ${raid?.monsterName || "怪物"}** 正在侵擾這塊地。`,
              "回 `/農場` 點「防禦」擊退牠才能收成",
              result.trap,
            )],
            flags: MessageFlags.IsComponentsV2,
          });
        }
        if (result.reason === "not_ready") {
          const readyLine = result.readyAt
            ? `這塊地的作物還在成長，成熟時間：<t:${Math.floor(result.readyAt / 1000)}:R>`
            : "這塊地的作物還在成長。";
          return interaction.editReply({
            components: [errorContainer(
              "⏱️ 還沒成熟",
              readyLine,
              "用 `/農場 施肥` 縮短成長時間",
              result.trap,
            )],
            flags: MessageFlags.IsComponentsV2,
          });
        }
        if (result.reason === "veggie_bag_full") {
          const def = cropDefs[result.crop] || {};
          return interaction.editReply({
            components: [errorContainer(
              "🥬 菜籃滿了，收不下！",
              `**目前菜籃**：${result.used} / ${result.cap} 個（已滿）\n${def.emoji || ""} ${def.name || "作物"} 還留在地塊上，先賣掉一些菜再收。`,
              "到 `/背包` →「🌾 農場」點「賣全部」，或到 `/商店` 買背包擴充（一次擴礦石袋／魚袋／菜籃 各 +5）",
              result.trap,
            )],
            flags: MessageFlags.IsComponentsV2,
          });
        }
        return interaction.editReply("🔧 收成失敗，請稍後再試。");
      }

      const def = result.cropDef;
      const yieldText = result.yieldBonus > 0
        ? `（基礎 ${result.baseCoins} × 收成 +${Math.round(result.yieldBonus * 100)}%）`
        : "";

      const lines = [
        `🌾 收成：**${def.emoji} ${def.name}** ×${result.harvestCount}` +
          (result.worldYieldCountBonus > 0
            ? `（含世界事件 +${result.worldYieldCountBonus} 個）`
            : ""),
        `💰 賣得金幣：**+${result.coins} 幣** ${yieldText}`,
      ];
      if (result.xpGained > 0) lines.push(`⭐ 經驗值：**+${result.xpGained}**`);
      lines.push(...reportLines(result.trap));
      if (result.fertilizers.length > 0) {
        const fertNames = result.fertilizers
          .map((k) => fertilizerDefs[k]?.emoji || "")
          .join("");
        lines.push(`💧 已施肥：${fertNames}（${result.fertilizers.length} 次）`);
      }
      for (const drop of result.bonusDrops) {
        if (drop.kind === "fragment") lines.push(`✨ 額外掉落：傳說碎片 ×${drop.amount}`);
        if (drop.kind === "rare_bait") lines.push(`✨ 額外掉落：稀有魚餌 ×${drop.amount}`);
      }
      const veggieBagWarn = bagStatusLine({
        label: "菜籃",
        used: result.veggieBagUsed,
        cap: result.veggieBagCap,
        enforceAt: farming.bagLimitEnforceAt,
        sellHint: "到 `/背包` →「🌾 農場」賣菜",
      });
      if (veggieBagWarn) lines.push(veggieBagWarn);

      const container = new ContainerBuilder()
        .setAccentColor(0x2ecc71)
        .addTextDisplayComponents(
          new TextDisplayBuilder().setContent(`# 🌟 收成成功！`),
        )
        .addSeparatorComponents(new SeparatorBuilder())
        .addTextDisplayComponents(new TextDisplayBuilder().setContent(lines.join("\n")))
        .addSeparatorComponents(new SeparatorBuilder())
        .addTextDisplayComponents(
          new TextDisplayBuilder().setContent(
            "-# 💡 蔬菜可用 `/烹飪` 製成 farm_yield buff，或 `/賣出` 賣給系統",
          ),
        )
        .addActionRowComponents(
          new ActionRowBuilder<ButtonBuilder>().addComponents(
            new ButtonBuilder()
              .setCustomId(`farm_view_${interaction.user.id}`)
              .setLabel("回到農場")
              .setEmoji("🌾")
              .setStyle(ButtonStyle.Secondary),
          ),
        );

      await interaction.editReply({
        components: [container],
        flags: MessageFlags.IsComponentsV2,
      });

      const harvestNote = buildHarvestAnnouncement({ user: interaction.user, result });
      if (harvestNote) {
        sendFarmAnnouncement(client, interaction.guildId as string, interaction.channel as SendableChannels | null, harvestNote).catch(() => {});
      }

      const nextReadyAt = await farmService.getNextReadyAt(
        client,
        interaction.user.id,
        interaction.guildId as string,
      );
      reminder.refreshIfEnabled(client, {
        userId: interaction.user.id,
        guildId: interaction.guildId as string,
        type: "farm",
        readyAt: nextReadyAt,
      }).catch(() => {});

      const hooks = farmHarvestQuestHooks(result);
      await applyQuestHooks(
        client,
        {
          interaction,
          user: interaction.user,
          userId: interaction.user.id,
          guildId: interaction.guildId as string,
          member: interaction.member,
          username: interaction.user.username,
        },
        hooks,
      ).catch(() => {});
    } catch (error) {
      logger.error(`/農場 收成:\n${error}\n${errStack(error)}`);
      await interaction.editReply("🔧 收成失敗，請呼叫舒舒！").catch(() => {});
    }
  },
};

export = command;
