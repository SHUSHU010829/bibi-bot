import {
  SlashCommandBuilder,
  ContainerBuilder,
  TextDisplayBuilder,
  SeparatorBuilder,
  SectionBuilder,
  ActionRowBuilder,
  ButtonBuilder,
  ButtonStyle,
  ModalBuilder,
  TextInputBuilder,
  TextInputStyle,
  MessageFlags,
  InteractionContextType,
} from "discord.js";

import { mining } from "../../config";
import mineService = require("../../features/mining/mineService");
import diamondAnnouncer = require("../../features/mining/diamondAnnouncer");
import gameTitleService = require("../../features/gameTitles/gameTitleService");
import applyQuestHooks = require("../../features/quests/applyQuestHooks");
import reminder = require("../../features/notify/cooldownReminderService");
import eventEngine = require("../../features/event/eventEngine");
import type { OreDefLike } from "../../features/event/eventEngine";
import { oreLabel } from "../../features/mining/oreLabel";
import {
  buildOverflowConfirmView,
  overflowLineText,
} from "../../features/mining/overflowConfirm";
import { COIN_EMOJI } from "../../constants/coin";
import type { FreeActionState } from "../../features/mining/freeActions";
import type { BibiCommand, CommandEntryInteraction } from "../../types/command";

// config 的查表物件在 JSON 推論下是逐鍵的字面值型別，但這些 key 來自玩家裝備與
// 活動礦石，所以查表時統一當 Record 看（不放寬 config 自己的型別）。
const pickaxeDefs = (mining?.pickaxes || {}) as Record<
  string,
  Partial<NonNullable<typeof mining.pickaxes>[keyof NonNullable<typeof mining.pickaxes>]>
>;
const oreDefs = (mining?.ores || {}) as unknown as Record<string, OreDefLike | undefined>;

/** 修理工具的庫存資訊（service 一併回傳，供按鈕顯示） */
interface RepairToolInfo {
  tier: string;
  name: string;
  count: number;
  emoji?: string;
}

/** mineService.mineBatch 的 onProgress 參數與單步紀錄 */
type MineProgress = NonNullable<
  NonNullable<Parameters<typeof mineService.mineBatch>[1]>["onProgress"]
> extends (p: infer P) => unknown
  ? P
  : never;
type MineBatchStep = MineProgress["step"];
import { errStack } from "../../utils/errorInfo";
import type { ChatInputCommandInteraction, Client } from "discord.js";
import { commandChannelLinkId } from "../../features/guildSettings/service";
import logger = require("../../utils/logger");

// 「背包滿了，繼續挖礦讓溢出折金幣」確認鈕 customId
const MINE_OVERFLOW_CONFIRM_PREFIX = "mine_overflow_confirm_";
const MINE_OVERFLOW_CANCEL_PREFIX = "mine_overflow_cancel_";

// 稀有礦石（幸運礦工任務）
const RARE_ORES = ["iron", "gold", "diamond"];

function pickaxeLabel(key: string) {
  const def = pickaxeDefs[key] || {};
  return `${def.emoji || "⛏️"} ${def.name || key}`;
}

// 挖礦後顯示背包空位剩餘；快滿時提醒清空間，已滿時提示繼續挖會折金幣。
function backpackSpaceLine({
  backpackFree,
  backpackUsed: used,
  backpackCap: cap,
}: {
  backpackFree?: number;
  backpackUsed?: number;
  backpackCap?: number;
}) {
  if (typeof backpackFree !== "number" || typeof cap !== "number") return "";
  if (backpackFree <= 0) {
    return (
      `**🎒 背包空位**\n已滿（${used}/${cap}）\n` +
      "-# 再挖會直接折成金幣，先去 `/賣礦` 或 `/合成` 騰出空間吧！"
    );
  }
  const warn = backpackFree <= 5 ? "（快滿了）" : "";
  let line = `**🎒 背包空位**\n剩餘 **${backpackFree}**／共 ${cap} 格${warn}`;
  if (warn) line += "\n-# 快滿了！考慮先去 `/賣礦` 或 `/合成` 清出空間。";
  return line;
}

// 訂閱免冷卻挖礦是「插隊挖一次」，原本的冷卻繼續跑，要講清楚免得玩家以為冷卻被重設。
function freeMineLine({
  usedFreeMine,
  freeMineLeft,
  freeMineLimit,
}: {
  usedFreeMine?: boolean;
  freeMineLeft?: number;
  freeMineLimit?: number;
}) {
  if (!usedFreeMine) return "";
  return `\n-# ⚡ 已用訂閱免冷卻挖礦（冷卻照跑）・今日還剩 **${freeMineLeft}**／${freeMineLimit} 次`;
}

// 「找鑑定師賭石」按鈕 customId 格式：mining_appraise_<ownerId>_<mineTs>
// mineTs 用來對上 DB 的 pending_appraisal.ts，確保只認最新一次挖礦、且單次有效。
const APPRAISE_PREFIX = "mining_appraise_";
const MAX_LABEL_LEN = 80;

// 冷卻中的 /挖礦 訊息上「🎫 使用 CD 縮短券」按鈕。
const MINE_CD_TICKET_PREFIX = "mine_cd_use_ticket_";

function parseMineCdTicketId(customId: string) {
  if (!customId || !customId.startsWith(MINE_CD_TICKET_PREFIX)) return null;
  const ownerId = customId.slice(MINE_CD_TICKET_PREFIX.length);
  if (!ownerId) return null;
  return { ownerId };
}

// 挖礦成功訊息上「⛏️ 再挖一次」按鈕。customId = mine_again_<ownerId>
const MINE_AGAIN_PREFIX = "mine_again_";

function parseMineAgainId(customId: string) {
  if (!customId || !customId.startsWith(MINE_AGAIN_PREFIX)) return null;
  const ownerId = customId.slice(MINE_AGAIN_PREFIX.length);
  return ownerId ? { ownerId } : null;
}

// 挖礦成功訊息上「🎒 查看背包」按鈕。customId = mine_bag_<ownerId>
const MINE_BAG_PREFIX = "mine_bag_";

function parseMineBagId(customId: string) {
  if (!customId || !customId.startsWith(MINE_BAG_PREFIX)) return null;
  const ownerId = customId.slice(MINE_BAG_PREFIX.length);
  return ownerId ? { ownerId } : null;
}

// 連續挖礦（批次）按鈕。customId = mine_batch_<ownerId>
// 需 Lv.<unlockLevel> 解鎖並持有 CD 縮短券，實際門檻在 handler 點按時驗證。
const MINE_BATCH_PREFIX = "mine_batch_";

function parseMineBatchId(customId: string) {
  if (!customId || !customId.startsWith(MINE_BATCH_PREFIX)) return null;
  const ownerId = customId.slice(MINE_BATCH_PREFIX.length);
  // 排除 mine_batch_qty_ / mine_batch_fix_ 這類子型別（純數字 snowflake 不含底線）
  if (!ownerId || ownerId.includes("_")) return null;
  return { ownerId };
}

function batchUnlockLevel() {
  return mining?.batch?.unlockLevel || 0;
}

function mineAgainRow(ownerId: string, { includeBatch = false } = {}) {
  const row = new ActionRowBuilder<ButtonBuilder>().addComponents(
    new ButtonBuilder()
      .setCustomId(`${MINE_AGAIN_PREFIX}${ownerId}`)
      .setLabel("再挖一次")
      .setEmoji("⛏️")
      .setStyle(ButtonStyle.Primary),
    new ButtonBuilder()
      .setCustomId(`${MINE_BAG_PREFIX}${ownerId}`)
      .setLabel("查看背包")
      .setEmoji("🎒")
      .setStyle(ButtonStyle.Secondary),
  );
  if (includeBatch && mining?.batch?.enabled) {
    row.addComponents(
      new ButtonBuilder()
        .setCustomId(`${MINE_BATCH_PREFIX}${ownerId}`)
        .setLabel("連續挖礦")
        .setEmoji("🔁")
        .setStyle(ButtonStyle.Secondary),
    );
  }
  return row;
}

// 鎬子耐久警告文案的單一來源（單次挖礦 / 連續挖礦 / 冷卻畫面共用）。
// 健康時回 null，由呼叫端印自己的中性行。
function pickaxeDurabilityWarnLine(pickaxe: string, durability: number, maxDurability?: number) {
  const warn = mining?.durabilityWarn || {};
  const label = pickaxeLabel(pickaxe);
  const maxText = typeof maxDurability === "number" ? `/${maxDurability}` : "";
  if (typeof warn.critical === "number" && durability <= warn.critical) {
    return `🚨 **鎬子快斷了！**\n${label} 只剩 **${durability}**${maxText} 次，再挖就會斷裂退回木鎬。\n-# 快去 \`/合成\` 一把新的、或到 \`/背包\` 用劣質磨石補耐久！`;
  }
  if (typeof warn.low === "number" && durability <= warn.low) {
    return `⚠️ **鎬子耐久偏低**\n${label} 剩 **${durability}**${maxText} 次\n-# 建議先去 \`/合成\` 備一把、或到 \`/背包\` 用劣質磨石補耐久。`;
  }
  return null;
}

function pickaxeDurabilityLine(
  pickaxe: string,
  durability: number | null,
  maxDurability: number | null,
) {
  if (!pickaxe || pickaxe === "wood" || durability === null || durability === undefined) {
    return `🪓 **目前鎬子**\n${pickaxeLabel("wood")}（無耐久消耗）`;
  }
  const maxText = typeof maxDurability === "number" ? `/${maxDurability}` : "";
  return (
    pickaxeDurabilityWarnLine(pickaxe, durability, maxDurability ?? undefined) ||
    `🪓 **目前鎬子**\n${pickaxeLabel(pickaxe)}・耐久 ${durability}${maxText} 次`
  );
}

function buildCooldownView({
  ownerId,
  readyAt,
  cdTickets,
  cdTicketUsedToday,
  cdTicketDailyLimit,
  cdTicketReductionMs,
  // 下面四個只有 /挖礦 自己的冷卻分支會帶。從「CD 縮短券」快捷路徑進來的冷卻畫面
  // 沒有這些資訊，那兩行（訂閱免冷卻、背包空位）本來就不會顯示，維持原行為。
  freeMineLimit = 0,
  notifyEnabled,
  pickaxe,
  pickaxeDurability,
  pickaxeMaxDurability,
  backpackFree,
  backpackUsed,
  backpackCap,
}: {
  ownerId: string;
  readyAt: number;
  cdTickets: number;
  cdTicketUsedToday: number;
  cdTicketDailyLimit: number;
  cdTicketReductionMs: number;
  freeMineLimit?: number;
  notifyEnabled: boolean;
  pickaxe: string;
  pickaxeDurability: number | null;
  pickaxeMaxDurability: number | null;
  backpackFree?: number;
  backpackUsed?: number;
  backpackCap?: number;
}) {
  const readyEpoch = Math.floor(readyAt / 1000);
  const reductionMin = Math.max(1, Math.round((cdTicketReductionMs || 0) / 60000));
  const overDailyLimit =
    cdTicketDailyLimit > 0 && cdTicketUsedToday >= cdTicketDailyLimit;

  const container = new ContainerBuilder()
    .setAccentColor(0xf1c40f)
    .addTextDisplayComponents(
      new TextDisplayBuilder().setContent(
        `# ⏳ 鎬子還在休息\n下次可挖礦：<t:${readyEpoch}:R>（<t:${readyEpoch}:t>）`,
      ),
    )
    .addSeparatorComponents(new SeparatorBuilder())
    .addTextDisplayComponents(
      new TextDisplayBuilder().setContent(
        pickaxeDurabilityLine(pickaxe, pickaxeDurability, pickaxeMaxDurability),
      ),
    );

  const bpLine = backpackSpaceLine({ backpackFree, backpackUsed, backpackCap });
  if (bpLine) {
    container.addTextDisplayComponents(
      new TextDisplayBuilder().setContent(bpLine),
    );
  }

  if (freeMineLimit > 0) {
    container.addTextDisplayComponents(
      new TextDisplayBuilder().setContent(
        `-# ⚡ 訂閱免冷卻挖礦今日已用完（${freeMineLimit}/${freeMineLimit}），台灣時間 00:00 重置`,
      ),
    );
  }

  if (cdTickets > 0 && !overDailyLimit) {
    container.addSectionComponents(
      new SectionBuilder()
        .addTextDisplayComponents(
          new TextDisplayBuilder().setContent(
            `🎫 **CD 縮短券** ×${cdTickets}\n-# 立即 -${reductionMin} 分；冷卻歸零會自動再挖一次`,
          ),
        )
        .setButtonAccessory(
          new ButtonBuilder()
            .setCustomId(`${MINE_CD_TICKET_PREFIX}${ownerId}`)
            .setLabel(`使用 1 張（-${reductionMin} 分）`)
            .setStyle(ButtonStyle.Primary),
        ),
    );
  } else if (cdTickets > 0 && overDailyLimit) {
    container.addTextDisplayComponents(
      new TextDisplayBuilder().setContent(
        `-# 🎫 今日 CD 縮短券已用 ${cdTicketUsedToday}/${cdTicketDailyLimit} 張，明天再用吧！`,
      ),
    );
  } else {
    container.addTextDisplayComponents(
      new TextDisplayBuilder().setContent(
        "-# 🎫 沒有 CD 縮短券，可到 `/商店` 看看，或等冷卻自然結束。",
      ),
    );
  }

  if (!notifyEnabled) {
    container.addTextDisplayComponents(
      new TextDisplayBuilder().setContent(
        "-# 🔔 想冷卻結束時收到提醒？用 `/設定 通知` 開啟挖礦到點通知。",
      ),
    );
  }

  // 冷卻結束後可直接點此再挖一次；冷卻未到則會再次顯示這個畫面。
  container
    .addSeparatorComponents(new SeparatorBuilder())
    .addTextDisplayComponents(
      new TextDisplayBuilder().setContent(
        `-# ⛏️ 冷卻結束後（<t:${readyEpoch}:R>）點「再挖一次」，或用券直接「連續挖礦」。`,
      ),
    )
    .addActionRowComponents(mineAgainRow(ownerId, { includeBatch: true }));

  return container;
}

function buildAppraiseRow(ownerId: string, ts: number, qty: number, feePerStone: number) {
  const fee = (feePerStone || 0) * (qty || 0);
  let label = `🔍 找鑑定師賭石（${qty} 顆・${fee.toLocaleString()} 金幣）`;
  if (label.length > MAX_LABEL_LEN) label = label.slice(0, MAX_LABEL_LEN);
  return new ActionRowBuilder<ButtonBuilder>().addComponents(
    new ButtonBuilder()
      .setCustomId(`${APPRAISE_PREFIX}${ownerId}_${ts}`)
      .setLabel(label)
      .setStyle(ButtonStyle.Secondary)
  );
}

function parseAppraiseId(customId: string) {
  if (!customId || !customId.startsWith(APPRAISE_PREFIX)) return null;
  const rest = customId.slice(APPRAISE_PREFIX.length);
  const us = rest.lastIndexOf("_");
  if (us <= 0) return null;
  const ownerId = rest.slice(0, us);
  const ts = Number(rest.slice(us + 1));
  if (!ownerId || !Number.isFinite(ts)) return null;
  return { ownerId, ts };
}

// 統一的挖礦執行流程，/挖礦 與「繼續（折金幣）」按鈕共用。
// allowOverflow=true 時 mineService 會跳過背包滿檢查、roll 出的礦溢出折金幣。
async function executeMine(client: Client, interaction: CommandEntryInteraction, { allowOverflow = false } = {}) {
  try {
    const result = await mineService.mine(client, {
      userId: interaction.user.id,
      guildId: interaction.guildId as string,
      member: interaction.member,
      username: interaction.user.username,
      allowOverflow,
    });

    if (!result.ok) {
      if (result.reason === "disabled") {
        return interaction.editReply("🔧 挖礦系統尚未啟動！");
      }
      if (result.reason === "cooldown") {
        const notifyState = await reminder.getState(client, {
          userId: interaction.user.id,
          guildId: interaction.guildId as string,
          type: "mining",
        });
        const container = buildCooldownView({
          ownerId: interaction.user.id,
          readyAt: result.readyAt,
          cdTickets: result.cdTickets,
          cdTicketUsedToday: result.cdTicketUsedToday,
          cdTicketDailyLimit: result.cdTicketDailyLimit,
          cdTicketReductionMs: result.cdTicketReductionMs,
          freeMineLimit: result.freeMineLimit,
          notifyEnabled: !!notifyState?.enabled,
          pickaxe: result.pickaxe,
          pickaxeDurability: result.pickaxeDurability,
          pickaxeMaxDurability: result.pickaxeMaxDurability,
          backpackFree: result.backpackFree,
          backpackUsed: result.backpackUsed,
          backpackCap: result.backpackCap,
        });
        return interaction.editReply({
          components: [container],
          flags: MessageFlags.IsComponentsV2,
        });
      }
      if (result.reason === "backpack_full") {
        const confirm = buildOverflowConfirmView({
          title: "背包已滿",
          body: "目前沒辦法放更多礦石。要繼續挖礦的話，這次挖到的礦會直接折成金幣入帳。",
          used: result.used,
          cap: result.cap,
          confirmCustomId: `${MINE_OVERFLOW_CONFIRM_PREFIX}${interaction.user.id}`,
          cancelCustomId: `${MINE_OVERFLOW_CANCEL_PREFIX}${interaction.user.id}`,
          confirmLabel: "繼續挖礦（折金幣）",
        });
        return interaction.editReply({
          components: [confirm],
          flags: MessageFlags.IsComponentsV2,
        });
      }
      return interaction.editReply("🔧 挖礦失敗，請稍後再試。");
    }

    const oreDef = eventEngine.resolveOreDef(result.ore) || oreDefs[result.ore];
    const value = (oreDef?.price || 0) * result.qty;
    const readyEpoch = Math.floor(result.newCooldownAt / 1000);

    if (result.ore === "diamond") {
      await sendLegendaryAnnouncement(client, interaction);
    }

    if (result.encounterDiamond) {
      await diamondAnnouncer
        .announceDiamond(client, {
          user: interaction.user,
          guildId: interaction.guildId as string,
          source: "encounter",
          qty: result.encounterDiamond,
          fallbackChannel: interaction.channel,
        })
        .catch(() => {});
    }

    const isEventOre = !!oreDef?.event;
    const headerTitle =
      result.ore === "diamond"
        ? `✨ 傳說！你挖到了${oreDef?.name || "傳說礦"}！`
        : isEventOre
          ? `🎉 限定！你挖到了${oreDef?.name || "限定礦"}！`
          : "⛏️ 挖礦成功";

    const minedLine =
      result.qty > 0
        ? `你挖到了 **${oreLabel(result.ore)} ×${result.qty}**！\n預估賣價：**${value.toLocaleString()}** ${COIN_EMOJI}`
        : `你挖到了 **${oreLabel(result.ore)} ×${result.overflowQty}**，但背包放不下，全部折成金幣入帳。`;

    const container = new ContainerBuilder()
      .setAccentColor(
        result.ore === "diamond" ? 0xff6ec7 : isEventOre ? 0x9b59b6 : 0xf1c40f,
      )
      .addTextDisplayComponents(
        new TextDisplayBuilder().setContent(`# ${headerTitle}\n${minedLine}`),
      )
      .addSeparatorComponents(new SeparatorBuilder())
      .addTextDisplayComponents(
        new TextDisplayBuilder().setContent(
          `**下次可挖礦**\n<t:${readyEpoch}:R>（<t:${readyEpoch}:t>）${freeMineLine(result)}`,
        ),
      )
      .addTextDisplayComponents(
        new TextDisplayBuilder().setContent(
          `**累積挖礦**\n${result.mineCountTotal.toLocaleString()} 次` +
            (result.xpGained > 0 ? `\n⭐ 經驗值 **+${result.xpGained}**` : ""),
        ),
      );

    // 背包滿溢出折金幣的提示（只有部份溢出 / 全溢出時才顯示）
    if (result.overflowQty > 0 && result.qty > 0) {
      container.addTextDisplayComponents(
        new TextDisplayBuilder().setContent(
          overflowLineText(result.ore, result.overflowQty, result.overflowCoins),
        ),
      );
    } else if (result.overflowQty > 0) {
      container.addTextDisplayComponents(
        new TextDisplayBuilder().setContent(
          `💰 折算金幣：**+${result.overflowCoins.toLocaleString()}** ${COIN_EMOJI}`,
        ),
      );
    }

    const bpLine = backpackSpaceLine(result);
    if (bpLine) {
      container.addTextDisplayComponents(new TextDisplayBuilder().setContent(bpLine));
    }

    const buffNotes: string[] = [];
    if (result.buff.consume.usePotion) {
      buffNotes.push(
        result.luckPotionLeft > 0
          ? `🍀 幸運藥水加成（剩 ${result.luckPotionLeft} 次）`
          : "🍀 幸運藥水加成（**這是最後一次，藥水用完了**）",
      );
    }
    if (result.buff.twitchLuckBonus > 0) {
      const tierLabel: Record<string, string> = { tier1: "T1", tier2: "T2", tier3: "T3" };
      const tierKey = result.buff.twitchTierKey;
      const tierName = (tierKey && tierLabel[tierKey]) || "";
      buffNotes.push(
        `<:twitch:1509949525618589786> 訂閱${tierName ? ` ${tierName}` : ""} 加成`,
      );
    }
    if (result.buff.donationLuckBonus > 0) {
      buffNotes.push("<:money:1509128163504947210> 贊助加成");
    }
    if (result.buff.eventLuckBonus > 0) {
      buffNotes.push("🎉 活動幸運加成");
    }
    if (result.buff.eventQtyBonus > 0) {
      buffNotes.push("🎉 活動數量加成");
    }
    if (buffNotes.length) {
      container.addTextDisplayComponents(
        new TextDisplayBuilder().setContent(
          `**挖礦幸運加成**\n${buffNotes.join(" ・ ")}`,
        ),
      );
    }

    if (result.foodBuffLines?.length) {
      container.addTextDisplayComponents(
        new TextDisplayBuilder().setContent(
          `**🍽️ 食物加成**\n${result.foodBuffLines.join("\n")}`,
        ),
      );
    }

    if (result.durabilityBroke) {
      const brokeDef = pickaxeDefs[result.pickaxeBefore] || {};
      container.addTextDisplayComponents(
        new TextDisplayBuilder().setContent(
          `-# 你的 ${brokeDef.name || result.pickaxeBefore} 耐久耗盡，已退回木鎬。`,
        ),
      );
      await dmPickaxeBroke(interaction, result.pickaxeBefore).catch(() => {});
    } else if (result.durabilityAfter !== null) {
      const after = result.durabilityAfter;
      const line =
        pickaxeDurabilityWarnLine(result.pickaxeBefore, after) ||
        `**鎬子耐久**\n${pickaxeLabel(result.pickaxeBefore)} 剩 ${after} 次`;
      container.addTextDisplayComponents(new TextDisplayBuilder().setContent(line));
      if (result.durabilityWarnCrossed) {
        dmPickaxeLowDurability(
          interaction,
          result.pickaxeBefore,
          after,
          result.durabilityWarnCrossed,
        ).catch(() => {});
      }
    }

    const notifyState = await reminder.getState(client, {
      userId: interaction.user.id,
      guildId: interaction.guildId as string,
      type: "mining",
    });
    const notifyEnabled = !!notifyState?.enabled;
    if (notifyEnabled) {
      await reminder.refreshIfEnabled(client, {
        userId: interaction.user.id,
        guildId: interaction.guildId as string,
        type: "mining",
        readyAt: result.newCooldownAt,
      });
    }

    if (result.encounter) {
      container
        .addSeparatorComponents(new SeparatorBuilder())
        .addTextDisplayComponents(
          new TextDisplayBuilder().setContent(
            `**${result.encounter.emoji} 突發事件：${result.encounter.name}**\n${result.encounter.body}`,
          ),
        );
    }

    if (result.appraisal) {
      container
        .addSeparatorComponents(new SeparatorBuilder())
        .addTextDisplayComponents(
          new TextDisplayBuilder().setContent(
            "**🔍 賭石**\n-# 付費請鑑定師逐顆開石頭，有機率變成更值錢的礦——也可能全部碎掉！只有剛挖到時能賭。",
          ),
        )
        .addActionRowComponents(
          buildAppraiseRow(
            interaction.user.id,
            result.appraisal.ts,
            result.appraisal.qty,
            result.appraisal.feePerStone,
          ),
        );
    }

    if (!notifyEnabled) {
      container.addTextDisplayComponents(
        new TextDisplayBuilder().setContent(
          "-# 🔔 想冷卻結束時收到提醒？用 `/設定 通知` 開啟挖礦到點通知。",
        ),
      );
    }

    container.addActionRowComponents(
      mineAgainRow(interaction.user.id, { includeBatch: true }),
    );

    await interaction.editReply({
      components: [container],
      flags: MessageFlags.IsComponentsV2,
    });

    gameTitleService
      .check(
        client,
        {
          userId: interaction.user.id,
          guildId: interaction.guildId as string,
          member: interaction.member,
        },
        ["mining"]
      )
      .catch(() => {});

    const mineHooks = [
      { questId: "daily_mine_3" },
      { questId: "weekly_mine_20" },
      { questId: "daily_cd_mine" },
      { questId: "weekly_cd_mine" },
    ];
    if (RARE_ORES.includes(result.ore)) {
      mineHooks.push({ questId: "daily_rare_ore" });
    }
    if (result.ore === "diamond") {
      mineHooks.push({ questId: "weekly_diamond" });
    }
    mineHooks.push(
      ...eventEngine.getEventQuestHooksByType("mine_count", { ore: result.ore }),
    );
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
      mineHooks
    );
  } catch (error) {
    logger.error(`/挖礦:\n${error}\n${errStack(error)}`);
    await interaction.editReply("🔧 挖礦失敗，請呼叫舒舒！").catch(() => {});
  }
}

// ── 連續挖礦（批次）──
const MINE_BATCH_MODAL_PREFIX = "mine_batch_qty_";
const MINE_BATCH_APPRAISE_PREFIX = "mine_bappr_";
const MINE_BATCH_APPRAISE_MODAL_PREFIX = "mine_bappr_qty_";

function parseMineBatchModalId(customId: string) {
  if (!customId || !customId.startsWith(MINE_BATCH_MODAL_PREFIX)) return null;
  const ownerId = customId.slice(MINE_BATCH_MODAL_PREFIX.length);
  return ownerId ? { ownerId } : null;
}

function parseBatchAppraiseId(customId: string) {
  if (!customId || !customId.startsWith(MINE_BATCH_APPRAISE_PREFIX)) return null;
  if (customId.startsWith(MINE_BATCH_APPRAISE_MODAL_PREFIX)) return null;
  const rest = customId.slice(MINE_BATCH_APPRAISE_PREFIX.length);
  const us = rest.lastIndexOf("_");
  if (us <= 0) return null;
  const ownerId = rest.slice(0, us);
  const ts = Number(rest.slice(us + 1));
  if (!ownerId || !Number.isFinite(ts)) return null;
  return { ownerId, ts };
}

function parseBatchAppraiseModalId(customId: string) {
  if (!customId || !customId.startsWith(MINE_BATCH_APPRAISE_MODAL_PREFIX)) return null;
  const rest = customId.slice(MINE_BATCH_APPRAISE_MODAL_PREFIX.length);
  const us = rest.lastIndexOf("_");
  if (us <= 0) return null;
  const ownerId = rest.slice(0, us);
  const ts = Number(rest.slice(us + 1));
  if (!ownerId || !Number.isFinite(ts)) return null;
  return { ownerId, ts };
}

function buildBatchCountModal({ ownerId, maxCount }: { ownerId: string; maxCount: number }) {
  const modal = new ModalBuilder()
    .setCustomId(`${MINE_BATCH_MODAL_PREFIX}${ownerId}`)
    .setTitle("連續挖礦");
  const input = new TextInputBuilder()
    .setCustomId("count")
    .setLabel(`要連續挖幾次？（最多 ${maxCount}）`.slice(0, 45))
    .setStyle(TextInputStyle.Short)
    .setRequired(true)
    .setMinLength(1)
    .setMaxLength(3)
    .setValue(String(maxCount))
    .setPlaceholder(`輸入 1～${maxCount}（每次依冷卻扣券，一張少 30 分，券不夠會自動停）`);
  modal.addComponents(new ActionRowBuilder<TextInputBuilder>().addComponents(input));
  return modal;
}

function buildBatchAppraiseModal({
  ownerId,
  ts,
  maxQty,
}: {
  ownerId: string;
  ts: number;
  maxQty: number;
}) {
  const modal = new ModalBuilder()
    .setCustomId(`${MINE_BATCH_APPRAISE_MODAL_PREFIX}${ownerId}_${ts}`)
    .setTitle("賭石");
  const input = new TextInputBuilder()
    .setCustomId("qty")
    .setLabel(`要賭幾顆石頭？（最多 ${maxQty}）`.slice(0, 45))
    .setStyle(TextInputStyle.Short)
    .setRequired(true)
    .setMinLength(1)
    .setMaxLength(3)
    .setValue(String(maxQty))
    .setPlaceholder(`輸入 1～${maxQty}，或 all 全賭`);
  modal.addComponents(new ActionRowBuilder<TextInputBuilder>().addComponents(input));
  return modal;
}

function buildBatchAppraiseRow(
  ownerId: string,
  ts: number,
  maxQty: number,
  feePerStone: number,
) {
  const maxFee = (feePerStone || 0) * (maxQty || 0);
  let label = `🔍 賭石（最多 ${maxQty} 顆・至多 ${maxFee.toLocaleString()} 金幣）`;
  if (label.length > MAX_LABEL_LEN) label = label.slice(0, MAX_LABEL_LEN);
  return new ActionRowBuilder<ButtonBuilder>().addComponents(
    new ButtonBuilder()
      .setCustomId(`${MINE_BATCH_APPRAISE_PREFIX}${ownerId}_${ts}`)
      .setLabel(label)
      .setStyle(ButtonStyle.Secondary),
    new ButtonBuilder()
      .setCustomId(`${MINE_BAG_PREFIX}${ownerId}`)
      .setLabel("查看背包")
      .setEmoji("🎒")
      .setStyle(ButtonStyle.Secondary),
  );
}

// 低耐久停止時，若玩家有維修工具，附一顆「直接修理」按鈕。
const MINE_BATCH_REPAIR_PREFIX = "mine_batch_fix_";

function parseMineBatchRepairId(customId: string) {
  if (!customId || !customId.startsWith(MINE_BATCH_REPAIR_PREFIX)) return null;
  const rest = customId.slice(MINE_BATCH_REPAIR_PREFIX.length);
  const us = rest.lastIndexOf("_");
  if (us <= 0) return null;
  const ownerId = rest.slice(0, us);
  const tier = rest.slice(us + 1);
  if (!ownerId || !tier) return null;
  return { ownerId, tier };
}

function buildBatchRepairRow(ownerId: string, repairTool: RepairToolInfo) {
  return new ActionRowBuilder<ButtonBuilder>().addComponents(
    new ButtonBuilder()
      .setCustomId(`${MINE_BATCH_REPAIR_PREFIX}${ownerId}_${repairTool.tier}`)
      .setLabel(`使用${repairTool.name}修理（剩 ${repairTool.count}）`.slice(0, 80))
      .setEmoji(repairTool.emoji || "🔧")
      .setStyle(ButtonStyle.Success),
  );
}

function buildBatchLockedView(required: number, current: number, passCount = 0) {
  const passHint =
    passCount > 0
      ? `-# 你有 **連續通行證** ×${passCount}，到 \`/背包\` 按「啟用」即可立刻連續挖礦 1 小時（無視等級）！`
      : "-# 想提前解鎖？可購買 **連續通行證**，啟用後 1 小時內無視等級連續挖礦與連續釣魚。";
  return new ContainerBuilder()
    .setAccentColor(0xe74c3c)
    .addTextDisplayComponents(
      new TextDisplayBuilder().setContent("# 🔒 連續挖礦 尚未解鎖"),
    )
    .addSeparatorComponents(new SeparatorBuilder())
    .addTextDisplayComponents(
      new TextDisplayBuilder().setContent(
        `**解鎖條件**\n等級 ${required}\n**目前等級**\nLv.${current}`,
      ),
    )
    .addTextDisplayComponents(
      new TextDisplayBuilder().setContent(
        "-# 多打工、發言、聊天升等到 Lv." + required + " 就能一次挖很多次！",
      ),
    )
    .addTextDisplayComponents(new TextDisplayBuilder().setContent(passHint))
    .addActionRowComponents(
      new ActionRowBuilder<ButtonBuilder>().addComponents(
        new ButtonBuilder()
          .setLabel("前往購買連續通行證")
          .setEmoji("🎟️")
          .setStyle(ButtonStyle.Link)
          .setURL("https://bibi.shushu.tw/donate"),
      ),
    );
}

function buildBatchNoTicketView(free: FreeActionState | null = null) {
  const container = new ContainerBuilder()
    .setAccentColor(0xe74c3c)
    .addTextDisplayComponents(
      new TextDisplayBuilder().setContent("# 🎫 沒有 CD 縮短券"),
    )
    .addSeparatorComponents(new SeparatorBuilder())
    .addTextDisplayComponents(
      new TextDisplayBuilder().setContent(
        "連續挖礦會照冷卻時間扣 **CD 縮短券**（一張少 30 分，冷卻 2 小時要 4 張），你目前的券不足以連續挖礦。",
      ),
    );
  const freeLimit = free?.limit || 0;
  if (freeLimit > 0) {
    container.addTextDisplayComponents(
      new TextDisplayBuilder().setContent(
        `-# ⚡ 訂閱免冷卻挖礦今日也用完了（${freeLimit}/${freeLimit}），台灣時間 00:00 重置`,
      ),
    );
  }
  return container.addTextDisplayComponents(
    new TextDisplayBuilder().setContent(
      "-# 到 `/商店` 買 CD 縮短券，再回來一次挖很多次！",
    ),
  );
}

// 連續挖礦「進行中」畫面：每跑幾次刷新一次，讓玩家即時看到過程（節流由呼叫端控制）。
function buildMineProgressView(p: MineProgress, steps: MineBatchStep[]) {
  const recent = steps.slice(-6).map((s) => {
    const got =
      s.qty > 0
        ? `${oreLabel(s.ore)} ×${s.qty}${s.overflow ? `（+${s.overflow} 折幣）` : ""}`
        : `${oreLabel(s.ore)} ×${s.overflow}（背包滿・折幣）`;
    return `${s.n}. ${got}`;
  });
  const tally =
    Object.entries(p.ores || {})
      .map(([o, q]) => `${oreLabel(o)} ×${q}`)
      .join("、") || "—";
  return new ContainerBuilder()
    .setAccentColor(0xf1c40f)
    .addTextDisplayComponents(
      new TextDisplayBuilder().setContent(
        `# ⛏️ 連續挖礦中…（${p.performed}/${p.requested}）`,
      ),
    )
    .addSeparatorComponents(new SeparatorBuilder())
    .addTextDisplayComponents(
      new TextDisplayBuilder().setContent(`**最近挖到**\n${recent.join("\n")}`),
    )
    .addTextDisplayComponents(
      new TextDisplayBuilder().setContent(`**目前累計**\n${tally}`),
    )
    .addTextDisplayComponents(
      new TextDisplayBuilder().setContent(
        `🎫 已用券 ×${p.ticketsSpent}\n-# ⛏️ 挖礦中，請稍候…`,
      ),
    );
}

// 執行連續挖礦並呈現匯總結果。假設 interaction 已 deferReply（公開）。
async function runMineBatch(
  client: Client,
  interaction: CommandEntryInteraction,
  { count }: { count?: number },
) {
  try {
    const progressSteps: MineBatchStep[] = [];
    let lastEditAt = 0;
    const PROGRESS_THROTTLE_MS = 900;
    const onProgress = async (p: MineProgress) => {
      progressSteps.push(p.step);
      const nowMs = Date.now();
      if (nowMs - lastEditAt < PROGRESS_THROTTLE_MS) return;
      lastEditAt = nowMs;
      await interaction
        .editReply({
          components: [buildMineProgressView(p, progressSteps)],
          flags: MessageFlags.IsComponentsV2,
        })
        .catch(() => {});
    };

    const result = await mineService.mineBatch(client, {
      userId: interaction.user.id,
      guildId: interaction.guildId as string,
      member: interaction.member,
      username: interaction.user.username,
      count,
      onProgress,
    });

    if (!result.ok) {
      if (result.reason === "level_locked") {
        return interaction.editReply({
          components: [buildBatchLockedView(result.required, result.current, result.passCount || 0)],
          flags: MessageFlags.IsComponentsV2,
        });
      }
      if (result.reason === "cooldown_no_ticket") {
        return interaction.editReply({
          components: [buildBatchNoTicketView(result.free)],
          flags: MessageFlags.IsComponentsV2,
        });
      }
      if (result.reason === "low_durability" && result.pickaxe) {
        const pk = pickaxeDefs[result.pickaxe] || {};
        const c = new ContainerBuilder()
          .setAccentColor(0xe74c3c)
          .addTextDisplayComponents(
            new TextDisplayBuilder().setContent("# 🛡️ 鎬子快壞了，先修一下"),
          )
          .addSeparatorComponents(new SeparatorBuilder())
          .addTextDisplayComponents(
            new TextDisplayBuilder().setContent(
              `你的 **${pk.name || result.pickaxe}** 只剩 1 次耐久，連續挖礦不會硬挖到它斷掉退回木鎬。`,
            ),
          )
          .addTextDisplayComponents(
            new TextDisplayBuilder().setContent(
              result.repairTool
                ? "-# 有維修工具！點下方按鈕直接修，或去 `/合成` 材料修理。"
                : "-# 先去 `/合成` 修理，或用 `/挖礦` 手動挖最後一下再合成新的。",
            ),
          );
        if (result.repairTool) {
          c.addActionRowComponents(
            buildBatchRepairRow(interaction.user.id, result.repairTool),
          );
        }
        dmPickaxeLowDurability(interaction, result.pickaxe, 1, "critical").catch(() => {});
        return interaction.editReply({ components: [c], flags: MessageFlags.IsComponentsV2 });
      }
      if (result.reason === "disabled") {
        return interaction.editReply("🔧 挖礦系統尚未啟動！");
      }
      return interaction.editReply("🔧 連續挖礦失敗，請稍後再試。");
    }

    const readyEpoch = Math.floor(result.newCooldownAt / 1000);
    const oreEntries = Object.entries(result.ores);
    let totalValue = 0;
    for (const [ore, q] of oreEntries) {
      const def: Partial<OreDefLike> = eventEngine.resolveOreDef(ore) || oreDefs[ore] || {};
      totalValue += (def.price || 0) * q;
    }
    const oreSummary = oreEntries.length
      ? oreEntries.map(([ore, q]) => `${oreLabel(ore)} ×${q}`).join("、")
      : "這批沒有礦石入袋";

    const title = result.stoppedEarly
      ? `⛏️ 連續挖礦中止（挖了 ${result.performed} 次）`
      : `⛏️ 連續挖礦 ×${result.performed} 完成`;

    const container = new ContainerBuilder()
      .setAccentColor(result.diamondQty > 0 ? 0xff6ec7 : 0xf1c40f)
      .addTextDisplayComponents(
        new TextDisplayBuilder().setContent(
          `# ${title}\n共挖了 **${result.performed}** 次` +
            (result.performed < result.requested
              ? `（原想挖 ${result.requested} 次，受券數/上限限制）`
              : ""),
        ),
      )
      .addSeparatorComponents(new SeparatorBuilder())
      .addTextDisplayComponents(
        new TextDisplayBuilder().setContent(
          `**這批挖到**\n${oreSummary}` +
            (totalValue > 0
              ? `\n預估賣價：**${totalValue.toLocaleString()}** ${COIN_EMOJI}`
              : ""),
        ),
      );

    if (result.overflowCoins > 0) {
      const foldedSummary = Object.entries(result.overflowOres)
        .map(([ore, q]) => `${oreLabel(ore)} ×${q}`)
        .join("、");
      container.addTextDisplayComponents(
        new TextDisplayBuilder().setContent(
          `🎒 背包放不下：${foldedSummary} → 折成 **+${result.overflowCoins.toLocaleString()}** ${COIN_EMOJI}`,
        ),
      );
    }

    const reductionMs = mining?.cdTicketReductionMs || 1800000;
    const perMine = result.lastCdMs
      ? Math.max(1, Math.ceil(result.lastCdMs / reductionMs))
      : 0;
    container.addTextDisplayComponents(
      new TextDisplayBuilder().setContent(
        `**消耗 CD 縮短券**\n×${result.ticketsSpent}` +
          (perMine
            ? `\n-# 🎫 每次挖礦約需 ${perMine} 張券（冷卻約 ${Math.round(result.lastCdMs / 60000)} 分，一張少 30 分）`
            : ""),
      ),
    );

    if (result.freeMinesSpent > 0) {
      container.addTextDisplayComponents(
        new TextDisplayBuilder().setContent(
          `-# ⚡ 其中 ${result.freeMinesSpent} 次用訂閱免冷卻次數，沒花到券`,
        ),
      );
    }

    if (result.stoppedNoTicket) {
      container.addTextDisplayComponents(
        new TextDisplayBuilder().setContent(
          (result.freeExhausted
            ? `-# 🎫 訂閱免冷卻次數用完、券也不夠了，連續挖礦在第 ${result.performed} 次後停止。到 \`/商店\` 補券再來。`
            : `-# 🎫 券不夠了，連續挖礦在第 ${result.performed} 次後停止。到 \`/商店\` 補券再來。`),
        ),
      );
    }

    const bpLine = backpackSpaceLine(result);
    if (bpLine) {
      container.addTextDisplayComponents(new TextDisplayBuilder().setContent(bpLine));
    }

    if (result.encounters.length > 0) {
      container.addTextDisplayComponents(
        new TextDisplayBuilder().setContent(
          `-# ⚡ 期間觸發了 ${result.encounters.length} 次突發事件`,
        ),
      );
    }

    if (result.lowDurabilityPickaxe) {
      const pk = pickaxeDefs[result.lowDurabilityPickaxe] || {};
      container.addTextDisplayComponents(
        new TextDisplayBuilder().setContent(
          `-# 🛡️ **${pk.name || result.lowDurabilityPickaxe}** 只剩 1 次耐久，為避免斷裂退回木鎬，連續挖礦已在斷掉前停止。去 \`/合成\` 修理，或用 \`/挖礦\` 手動挖最後一下。`,
        ),
      );
      dmPickaxeLowDurability(interaction, result.lowDurabilityPickaxe, 1, "critical").catch(
        () => {},
      );
    } else if (result.pickaxeBrokeFrom) {
      const brokeDef = pickaxeDefs[result.pickaxeBrokeFrom] || {};
      container.addTextDisplayComponents(
        new TextDisplayBuilder().setContent(
          `-# 💔 第 ${result.performed} 次挖礦時，你的 ${brokeDef.name || result.pickaxeBrokeFrom} 耐久耗盡、已退回木鎬，連續挖礦提前結束。`,
        ),
      );
      dmPickaxeBroke(interaction, result.pickaxeBrokeFrom).catch(() => {});
    } else if (typeof result.durabilityAfter === "number") {
      // 有耐久數字就必定有鎬子，這個 fallback 實際走不到
      const pickaxeKey = result.pickaxe || "";
      container.addTextDisplayComponents(
        new TextDisplayBuilder().setContent(
          pickaxeDurabilityWarnLine(pickaxeKey, result.durabilityAfter) ||
            `**鎬子耐久**\n${pickaxeLabel(pickaxeKey)} 剩 ${result.durabilityAfter} 次`,
        ),
      );
    }

    container
      .addSeparatorComponents(new SeparatorBuilder())
      .addTextDisplayComponents(
        new TextDisplayBuilder().setContent(
          `**下次可挖礦**\n<t:${readyEpoch}:R>（<t:${readyEpoch}:t>）\n**累積挖礦**\n${result.mineCountTotal.toLocaleString()} 次` +
            (result.xpGained > 0 ? `\n⭐ 經驗值 **+${result.xpGained}**` : ""),
        ),
      );

    if (result.stoppedLowDurability && result.repairTool) {
      container.addActionRowComponents(
        buildBatchRepairRow(interaction.user.id, result.repairTool),
      );
    }

    if (result.appraisal) {
      container
        .addSeparatorComponents(new SeparatorBuilder())
        .addTextDisplayComponents(
          new TextDisplayBuilder().setContent(
            `**🔍 賭石**\n這批挖到 **🪨 石頭 ×${result.appraisal.qty}**，可付費請鑑定師逐顆開，有機率變更值錢的礦——也可能碎掉。下方輸入要賭幾顆。`,
          ),
        )
        .addActionRowComponents(
          buildBatchAppraiseRow(
            interaction.user.id,
            result.appraisal.ts,
            result.appraisal.qty,
            result.appraisal.feePerStone,
          ),
        );
    } else {
      container.addActionRowComponents(
        new ActionRowBuilder<ButtonBuilder>().addComponents(
          new ButtonBuilder()
            .setCustomId(`${MINE_BAG_PREFIX}${interaction.user.id}`)
            .setLabel("查看背包")
            .setEmoji("🎒")
            .setStyle(ButtonStyle.Secondary),
        ),
      );
    }

    await interaction.editReply({
      components: [container],
      flags: MessageFlags.IsComponentsV2,
    });

    if (result.diamondQty > 0) {
      await diamondAnnouncer
        .announceDiamond(client, {
          user: interaction.user,
          guildId: interaction.guildId as string,
          source: "mine",
          qty: result.diamondQty,
          fallbackChannel: interaction.channel,
        })
        .catch(() => {});
    }
    if (result.encounterDiamond) {
      await diamondAnnouncer
        .announceDiamond(client, {
          user: interaction.user,
          guildId: interaction.guildId as string,
          source: "encounter",
          qty: result.encounterDiamond,
          fallbackChannel: interaction.channel,
        })
        .catch(() => {});
    }

    const notifyState = await reminder.getState(client, {
      userId: interaction.user.id,
      guildId: interaction.guildId as string,
      type: "mining",
    });
    if (notifyState?.enabled) {
      await reminder
        .refreshIfEnabled(client, {
          userId: interaction.user.id,
          guildId: interaction.guildId as string,
          type: "mining",
          readyAt: result.newCooldownAt,
        })
        .catch(() => {});
    }

    gameTitleService
      .check(
        client,
        {
          userId: interaction.user.id,
          guildId: interaction.guildId as string,
          member: interaction.member,
        },
        ["mining"],
      )
      .catch(() => {});

    const hooks = [
      { questId: "daily_mine_3", delta: result.performed },
      { questId: "weekly_mine_20", delta: result.performed },
      { questId: "daily_cd_mine", delta: result.performed },
      { questId: "weekly_cd_mine", delta: result.performed },
    ];
    if (result.rareActions > 0) {
      hooks.push({ questId: "daily_rare_ore", delta: result.rareActions });
    }
    if (result.diamondActions > 0) {
      hooks.push({ questId: "weekly_diamond", delta: result.diamondActions });
    }
    for (const [ore, c] of Object.entries(result.oreActionCounts)) {
      for (const h of eventEngine.getEventQuestHooksByType("mine_count", { ore })) {
        hooks.push({ ...h, delta: (h.delta ?? 1) * c });
      }
    }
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
    );
  } catch (error) {
    logger.error(`連續挖礦:\n${error}\n${errStack(error)}`);
    await interaction.editReply("🔧 連續挖礦失敗，請呼叫舒舒！").catch(() => {});
  }
}

async function sendLegendaryAnnouncement(client: Client, interaction: CommandEntryInteraction) {
  await diamondAnnouncer.announceDiamond(client, {
    user: interaction.user,
    guildId: interaction.guildId as string,
    source: "mine",
    fallbackChannel: interaction.channel,
  });
}

function miningChannelButtonRow(guildId: string | null, label: string) {
  const channelId = commandChannelLinkId(guildId, "mining");
  if (!guildId || !channelId) return null;
  return new ActionRowBuilder<ButtonBuilder>().addComponents(
    new ButtonBuilder()
      .setStyle(ButtonStyle.Link)
      .setLabel(label)
      .setURL(`https://discord.com/channels/${guildId}/${channelId}`)
  );
}

async function dmPickaxeBroke(interaction: CommandEntryInteraction, pickaxeBefore: string) {
  const container = new ContainerBuilder()
    .setAccentColor(0xed4245)
    .addTextDisplayComponents(
      new TextDisplayBuilder().setContent("### 💔 鎬子斷了！")
    )
    .addSeparatorComponents(new SeparatorBuilder())
    .addTextDisplayComponents(
      new TextDisplayBuilder().setContent(
        `你的 **${pickaxeLabel(pickaxeBefore)}** 耐久已耗盡，自動退回 **${pickaxeLabel("wood")}**。\n` +
          "-# 想繼續享受加成，到 `/合成` 再合成一把吧！"
      )
    );
  const row = miningChannelButtonRow(interaction.guildId, "前往頻道使用 /合成");
  if (row) container.addActionRowComponents(row);
  await interaction.user.send({
    components: [container],
    flags: MessageFlags.IsComponentsV2,
  });
}

async function dmPickaxeLowDurability(
  interaction: CommandEntryInteraction,
  pickaxeBefore: string,
  durabilityAfter: number,
  level: "critical" | "low",
) {
  const critical = level === "critical";
  const container = new ContainerBuilder()
    .setAccentColor(critical ? 0xed4245 : 0xfaa61a)
    .addTextDisplayComponents(
      new TextDisplayBuilder().setContent(
        critical ? "### 🚨 鎬子快斷了！" : "### ⚠️ 鎬子耐久偏低"
      )
    )
    .addSeparatorComponents(new SeparatorBuilder())
    .addTextDisplayComponents(
      new TextDisplayBuilder().setContent(
        critical
          ? `你的 **${pickaxeLabel(pickaxeBefore)}** 只剩 **${durabilityAfter}** 次耐久，下一次挖礦就會斷！`
          : `你的 **${pickaxeLabel(pickaxeBefore)}** 耐久剩 **${durabilityAfter}** 次，差不多該準備了。`
      )
    )
    .addTextDisplayComponents(
      new TextDisplayBuilder().setContent(
        "-# 趁還沒斷，到 `/合成` 再做一把、或到 `/背包` 用劣質磨石補滿耐久。"
      )
    );
  const row = miningChannelButtonRow(interaction.guildId, "前往頻道補救");
  if (row) container.addActionRowComponents(row);
  await interaction.user.send({
    components: [container],
    flags: MessageFlags.IsComponentsV2,
  });
}

const command: BibiCommand = {
  data: new SlashCommandBuilder()
    .setName("挖礦")
    .setDescription("挖礦！每隔一段時間可挖一次，挖到的礦石可賣錢或合成裝備 ⛏️")
    .setContexts(InteractionContextType.Guild),

  run: async (client, interaction) => {
    await interaction.deferReply();
    return executeMine(client, interaction, { allowOverflow: false });
  },
};

export = Object.assign(command, {
  APPRAISE_PREFIX,
  parseAppraiseId,
  oreLabel,
  executeMine,
  MINE_OVERFLOW_CONFIRM_PREFIX,
  MINE_OVERFLOW_CANCEL_PREFIX,
  MINE_CD_TICKET_PREFIX,
  parseMineCdTicketId,
  MINE_AGAIN_PREFIX,
  parseMineAgainId,
  MINE_BAG_PREFIX,
  parseMineBagId,
  buildCooldownView,
  MINE_BATCH_PREFIX,
  parseMineBatchId,
  MINE_BATCH_MODAL_PREFIX,
  parseMineBatchModalId,
  MINE_BATCH_APPRAISE_PREFIX,
  parseBatchAppraiseId,
  MINE_BATCH_APPRAISE_MODAL_PREFIX,
  parseBatchAppraiseModalId,
  buildBatchCountModal,
  buildBatchAppraiseModal,
  buildBatchLockedView,
  buildBatchNoTicketView,
  batchUnlockLevel,
  runMineBatch,
  MINE_BATCH_REPAIR_PREFIX,
  parseMineBatchRepairId,
});
