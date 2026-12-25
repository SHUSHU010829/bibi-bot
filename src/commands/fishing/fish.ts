import {
  SlashCommandBuilder,
  ContainerBuilder,
  TextDisplayBuilder,
  SeparatorBuilder,
  SectionBuilder,
  ActionRowBuilder,
  ButtonBuilder,
  ButtonStyle,
  StringSelectMenuBuilder,
  ModalBuilder,
  TextInputBuilder,
  TextInputStyle,
  MessageFlags,
  InteractionContextType,
} from "discord.js";

import { fishing } from "../../config";
import fishService = require("../../features/fishing/fishService");
import mineService = require("../../features/mining/mineService");
import { materialLabel } from "../../features/mining/craftMaterials";
import { toolEffectText } from "../../features/mining/repairTools";
import { bagStatusLine } from "../../features/mining/bagStatus";
import applyQuestHooks = require("../../features/quests/applyQuestHooks");
import eventEngine = require("../../features/event/eventEngine");
import reminder = require("../../features/notify/cooldownReminderService");
import type { QuestHook } from "../../features/quests/types";
import type { FreeActionState } from "../../features/mining/freeActions";
import type { BibiCommand, CommandEntryInteraction } from "../../types/command";
import type { FishBatchStep } from "../../features/fishing/fishService";

// config 的查表物件在 JSON 推論下是逐鍵的字面值型別，但這些 key 來自玩家輸入與 DB
// 欄位，所以查表時統一當 Record 看（不放寬 config 自己的型別）。
const rodDefs = (fishing?.rods || {}) as Record<
  string,
  Partial<NonNullable<typeof fishing.rods>[keyof NonNullable<typeof fishing.rods>]>
>;
const locationDefs = (fishing?.locations || {}) as Record<
  string,
  | NonNullable<typeof fishing.locations>[keyof NonNullable<typeof fishing.locations>]
  | undefined
>;
const recipeDefs = (fishing?.recipes || {}) as Record<
  string,
  | (NonNullable<typeof fishing.recipes>[keyof NonNullable<typeof fishing.recipes>] & {
      materials?: Record<string, number>;
    })
  | undefined
>;

/** mineService.getRodRepairPreview 的回傳 */
type RodRepairPreview = Awaited<ReturnType<typeof mineService.getRodRepairPreview>>;
/** 修理工具的庫存資訊（service 一併回傳，供按鈕顯示） */
interface RepairToolInfo {
  tier: string;
  name: string;
  count: number;
  emoji?: string;
  blocked?: boolean;
}

/** fishService.fishBatch 的 onProgress 參數 */
type FishProgress = NonNullable<
  NonNullable<Parameters<typeof fishService.fishBatch>[1]>["onProgress"]
> extends (p: infer P) => unknown
  ? P
  : never;
import { errStack } from "../../utils/errorInfo";
import type { ChatInputCommandInteraction, Client } from "discord.js";
import { commandChannelLinkId } from "../../features/guildSettings/service";
import logger = require("../../utils/logger");

// 冷卻中的 /釣魚 訊息上「🎫 使用 CD 縮短券」按鈕。
// customId 格式：fish_cd_use_ticket_<ownerId>_<location>
// 帶 location 是為了在「冷卻歸零自動再釣一次」時能還原玩家原本選的地點。
const FISH_CD_TICKET_PREFIX = "fish_cd_use_ticket_";

function parseFishCdTicketId(customId: string) {
  if (!customId || !customId.startsWith(FISH_CD_TICKET_PREFIX)) return null;
  const rest = customId.slice(FISH_CD_TICKET_PREFIX.length);
  const us = rest.indexOf("_");
  if (us <= 0) return null;
  const ownerId = rest.slice(0, us);
  const location = rest.slice(us + 1);
  if (!ownerId || !location) return null;
  return { ownerId, location };
}

// 冷卻訊息上「變更地點」下拉選單。customId = fish_loc_change_<ownerId>
const FISH_LOC_CHANGE_PREFIX = "fish_loc_change_";

function parseFishLocChangeId(customId: string) {
  if (!customId || !customId.startsWith(FISH_LOC_CHANGE_PREFIX)) return null;
  const ownerId = customId.slice(FISH_LOC_CHANGE_PREFIX.length);
  return ownerId ? { ownerId } : null;
}

// 釣魚結果訊息上「🎣 再釣一次」按鈕。
// customId 格式：fish_again_<ownerId>_<location>，帶 location 以延續同一釣場。
const FISH_AGAIN_PREFIX = "fish_again_";

function parseFishAgainId(customId: string) {
  if (!customId || !customId.startsWith(FISH_AGAIN_PREFIX)) return null;
  const rest = customId.slice(FISH_AGAIN_PREFIX.length);
  const us = rest.indexOf("_");
  if (us <= 0) return null;
  const ownerId = rest.slice(0, us);
  const location = rest.slice(us + 1);
  if (!ownerId || !location) return null;
  return { ownerId, location };
}

function fishAgainButton(ownerId: string, location: string) {
  return new ButtonBuilder()
    .setCustomId(`${FISH_AGAIN_PREFIX}${ownerId}_${location || "stream"}`)
    .setLabel("再釣一次")
    .setEmoji("🎣")
    .setStyle(ButtonStyle.Primary);
}

// 稀有魚餌「上鉤時自動吃 1 個」開關（預設關閉）。customId = fish_bait_auto_<ownerId>
// 狀態只寫在按鈕 label / style 上，切換時處理器就地改這顆按鈕即可（見 handleFishBaitAuto.js）。
const FISH_BAIT_AUTO_PREFIX = "fish_bait_auto_";

function parseFishBaitAutoId(customId: string) {
  if (!customId || !customId.startsWith(FISH_BAIT_AUTO_PREFIX)) return null;
  const ownerId = customId.slice(FISH_BAIT_AUTO_PREFIX.length);
  return ownerId ? { ownerId } : null;
}

function rareBaitToggleLabel(enabled: boolean) {
  return enabled ? "自動吃魚餌：開" : "自動吃魚餌：關";
}

function rareBaitToggleButton(ownerId: string, enabled: boolean) {
  return new ButtonBuilder()
    .setCustomId(`${FISH_BAIT_AUTO_PREFIX}${ownerId}`)
    .setLabel(rareBaitToggleLabel(enabled))
    .setEmoji("🎏")
    .setStyle(enabled ? ButtonStyle.Success : ButtonStyle.Secondary);
}

// 釣魚結果訊息上的稀有魚餌開關區塊：庫存與開關擺在一起，按鈕緊貼該項目。
// 沒魚餌又沒開過開關就整塊不顯示，免得占版面。
function addRareBaitSection(
  container: ContainerBuilder,
  ownerId: string,
  { enabled, owned }: { enabled?: boolean; owned?: number },
) {
  const count = owned || 0;
  if (!enabled && count <= 0) return;
  const bonus = fishing.rareBaitBonus ?? 1;
  const stock =
    count > 0
      ? `**🎏 稀有魚餌** ×${count}`
      : "**🎏 稀有魚餌** ×0（用完了，種黑玫瑰再收成看看）";
  container.addSectionComponents(
    new SectionBuilder()
      .addTextDisplayComponents(
        new TextDisplayBuilder().setContent(
          `${stock}\n-# 開啟後每次上鉤自動吃 1 個，稀有魚偏移 +${bonus}・預設關閉，按鈕可隨時切換`,
        ),
      )
      .setButtonAccessory(rareBaitToggleButton(ownerId, !!enabled)),
  );
}

// 連續釣魚（批次）。customId = fish_batch_<ownerId>_<location>
const FISH_BATCH_PREFIX = "fish_batch_";
const FISH_BATCH_MODAL_PREFIX = "fish_batch_qty_";

function parseFishBatchId(customId: string) {
  if (!customId || !customId.startsWith(FISH_BATCH_PREFIX)) return null;
  if (customId.startsWith(FISH_BATCH_MODAL_PREFIX)) return null;
  if (customId.startsWith(FISH_BATCH_REPAIR_PREFIX)) return null;
  const rest = customId.slice(FISH_BATCH_PREFIX.length);
  const us = rest.indexOf("_");
  if (us <= 0) return null;
  const ownerId = rest.slice(0, us);
  const location = rest.slice(us + 1);
  if (!ownerId || !location) return null;
  return { ownerId, location };
}

function parseFishBatchModalId(customId: string) {
  if (!customId || !customId.startsWith(FISH_BATCH_MODAL_PREFIX)) return null;
  const rest = customId.slice(FISH_BATCH_MODAL_PREFIX.length);
  const us = rest.indexOf("_");
  if (us <= 0) return null;
  const ownerId = rest.slice(0, us);
  const location = rest.slice(us + 1);
  if (!ownerId || !location) return null;
  return { ownerId, location };
}

function batchUnlockLevel() {
  return fishing?.batch?.unlockLevel || 0;
}

// 低耐久停止時的兩種原地修理：背包材料，或手上的維修工具（跟鎬子共用同一批工具）。
const FISH_BATCH_REPAIR_PREFIX = "fish_batch_fix_";
const FISH_BATCH_TOOL_REPAIR_PREFIX = "fish_toolfix_";

function parseFishBatchRepairId(customId: string) {
  if (!customId || !customId.startsWith(FISH_BATCH_REPAIR_PREFIX)) return null;
  const rest = customId.slice(FISH_BATCH_REPAIR_PREFIX.length);
  const us = rest.indexOf("_");
  if (us <= 0) return null;
  const ownerId = rest.slice(0, us);
  const location = rest.slice(us + 1);
  if (!ownerId || !location) return null;
  return { ownerId, location };
}

// fish_toolfix_<ownerId>_<tier>_<location>
function parseFishBatchToolRepairId(customId: string) {
  if (!customId || !customId.startsWith(FISH_BATCH_TOOL_REPAIR_PREFIX)) return null;
  const parts = customId.slice(FISH_BATCH_TOOL_REPAIR_PREFIX.length).split("_");
  if (parts.length < 3) return null;
  const [ownerId, tier, ...loc] = parts;
  const location = loc.join("_");
  if (!ownerId || !tier || !location) return null;
  return { ownerId, tier, location };
}

// 兩顆修理按鈕併在同一個 ActionRow：低耐久畫面已經很滿，能省一排就省一排。
function fishBatchRepairRow(ownerId: string, location: string, tool?: RepairToolInfo | null) {
  const row = new ActionRowBuilder<ButtonBuilder>().addComponents(
    new ButtonBuilder()
      .setCustomId(`${FISH_BATCH_REPAIR_PREFIX}${ownerId}_${location || "stream"}`)
      .setLabel("用材料修理釣竿")
      .setEmoji("🔧")
      .setStyle(ButtonStyle.Success),
  );
  if (tool && !tool.blocked) {
    row.addComponents(
      new ButtonBuilder()
        .setCustomId(
          `${FISH_BATCH_TOOL_REPAIR_PREFIX}${ownerId}_${tool.tier}_${location || "stream"}`,
        )
        .setLabel(`用${tool.name}修理（剩 ${tool.count}）`.slice(0, 80))
        .setEmoji(tool.emoji || "🔧")
        .setStyle(ButtonStyle.Primary),
    );
  }
  return row;
}

// 在低耐久畫面加上兩種修理方式的說明（材料成本含持有量、維修工具效果）＋按鈕。
// preview 來自 mineService.getRodRepairPreview（唯讀，不扣材料也不扣工具）。
function addRodRepairSection(
  container: ContainerBuilder,
  ownerId: string,
  location: string,
  preview?: RodRepairPreview | null,
) {
  if (preview?.ok) {
    const costLine = preview.items
      .map((m) => `${materialLabel(m.mat, m.need)}（有 ${m.have}）`)
      .join("、");
    container.addTextDisplayComponents(
      new TextDisplayBuilder().setContent(
        `**🔧 材料修理釣竿**\n需要：${costLine}` +
          (preview.affordable ? "" : "\n-# ⚠️ 材料不足，補齊後再修。"),
      ),
    );
  }
  const tool = preview?.tool;
  if (tool) {
    container.addTextDisplayComponents(
      new TextDisplayBuilder().setContent(
        `**🛠️ 維修工具修理釣竿**\n${tool.emoji || "🔧"} ${tool.name} ×${tool.count}（${toolEffectText(tool)}）` +
          (tool.blocked
            ? `\n-# ⚠️ 這張會把耐久上限降到 ${tool.maxAfter}，低於 10 不可用，改走材料修理。`
            : ""),
      ),
    );
  }
  container.addActionRowComponents(fishBatchRepairRow(ownerId, location, tool));
}

function fishBatchButton(ownerId: string, location: string) {
  return new ButtonBuilder()
    .setCustomId(`${FISH_BATCH_PREFIX}${ownerId}_${location || "stream"}`)
    .setLabel("連續釣魚")
    .setEmoji("🔁")
    .setStyle(ButtonStyle.Secondary);
}

function buildBatchCountModal({
  ownerId,
  location,
  maxCount,
}: {
  ownerId: string;
  location: string;
  maxCount: number;
}) {
  const modal = new ModalBuilder()
    .setCustomId(`${FISH_BATCH_MODAL_PREFIX}${ownerId}_${location || "stream"}`)
    .setTitle("連續釣魚");
  const input = new TextInputBuilder()
    .setCustomId("count")
    .setLabel(`要連續釣幾竿？（最多 ${maxCount}）`.slice(0, 45))
    .setStyle(TextInputStyle.Short)
    .setRequired(true)
    .setMinLength(1)
    .setMaxLength(3)
    .setValue(String(maxCount))
    .setPlaceholder(`輸入 1～${maxCount}（每竿依冷卻扣券，一張少 30 分，券不夠會自動停）`);
  modal.addComponents(new ActionRowBuilder<TextInputBuilder>().addComponents(input));
  return modal;
}

function buildBatchLockedView(required: number, current: number, passCount = 0) {
  const passHint =
    passCount > 0
      ? `-# 你有 **連續通行證** ×${passCount}，到 \`/背包\` 按「啟用」即可立刻連續釣魚 1 小時（無視等級）！`
      : "-# 想提前解鎖？可購買 **連續通行證**，啟用後 1 小時內無視等級連續挖礦與連續釣魚。";
  return new ContainerBuilder()
    .setAccentColor(0xe74c3c)
    .addTextDisplayComponents(
      new TextDisplayBuilder().setContent("# 🔒 連續釣魚 尚未解鎖"),
    )
    .addSeparatorComponents(new SeparatorBuilder())
    .addTextDisplayComponents(
      new TextDisplayBuilder().setContent(
        `**解鎖條件**\n等級 ${required}\n**目前等級**\nLv.${current}`,
      ),
    )
    .addTextDisplayComponents(
      new TextDisplayBuilder().setContent(
        `-# 升等到 Lv.${required} 就能一次釣很多竿！`,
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
        "連續釣魚會照冷卻時間扣 **CD 縮短券**（一張少 30 分，冷卻越長扣越多），你目前的券不足以連續釣魚。",
      ),
    );
  const freeLimit = free?.limit || 0;
  if (freeLimit > 0) {
    container.addTextDisplayComponents(
      new TextDisplayBuilder().setContent(
        `-# ⚡ 訂閱免冷卻釣魚今日也用完了（${freeLimit}/${freeLimit}），台灣時間 00:00 重置`,
      ),
    );
  }
  return container.addTextDisplayComponents(
    new TextDisplayBuilder().setContent(
      "-# 到 `/商店` 買 CD 縮短券，再回來一次釣很多竿！",
    ),
  );
}

function locationChoices() {
  return Object.entries(fishing?.locations || {}).map(([key, def]) => ({
    name: `${def.emoji} ${def.name}`,
    value: key,
  }));
}

function rodLabel(key: string) {
  const def = rodDefs[key] || {};
  return `${def.emoji || "🎣"} ${def.name || key}`;
}

// 釣竿耐久警告文案的單一來源（單竿 / 連續釣魚 / 冷卻畫面共用）。
// 健康時回 null，由呼叫端印自己的中性行。
function rodDurabilityWarnLine(rodKey: string, durability: number, maxDurability?: number) {
  const warn = fishing?.durabilityWarn || {};
  const label = rodLabel(rodKey);
  const maxText = typeof maxDurability === "number" ? `/${maxDurability}` : "";
  if (typeof warn.critical === "number" && durability <= warn.critical) {
    return `🚨 **釣竿快斷了！**\n${label} 只剩 **${durability}**${maxText} 次，再釣就會斷裂退回竹釣竿。\n-# 快去 \`/合成\` 一支新的！`;
  }
  if (typeof warn.low === "number" && durability <= warn.low) {
    return `⚠️ **釣竿耐久偏低**\n${label} 剩 **${durability}**${maxText} 次\n-# 建議先去 \`/合成\` 備一支。`;
  }
  return null;
}

// 「使用釣竿」那行後面的耐久尾巴：釣到魚、釣到非魚（垃圾 / 寶物）共用同一份，
// 兩邊各寫一份就會像先前那樣只有其中一邊看得到剩餘次數。
function rodDurabilityStatus(result: { rodKey?: string; rodDurabilityAfter?: number | null }) {
  const after = result.rodDurabilityAfter;
  if (result.rodKey === "bamboo" || typeof after !== "number") {
    return { text: "", warnLevel: null };
  }
  const warn = fishing?.durabilityWarn || {};
  if (typeof warn.critical === "number" && after <= warn.critical) {
    return { text: `（🚨 耐久剩 ${after}）`, warnLevel: "critical" };
  }
  if (typeof warn.low === "number" && after <= warn.low) {
    return { text: `（⚠️ 耐久剩 ${after}）`, warnLevel: "low" };
  }
  return { text: `（耐久剩 ${after}）`, warnLevel: null };
}

function rodDurabilityLine(
  rodKey: string,
  durability: number | null,
  maxDurability: number | null,
) {
  if (!rodKey || rodKey === "bamboo" || durability === null || durability === undefined) {
    return `🪝 **目前釣竿**\n${rodLabel("bamboo")}（無耐久消耗）`;
  }
  const maxText = typeof maxDurability === "number" ? `/${maxDurability}` : "";
  return (
    rodDurabilityWarnLine(rodKey, durability, maxDurability ?? undefined) ||
    `🪝 **目前釣竿**\n${rodLabel(rodKey)}・耐久 ${durability}${maxText} 次`
  );
}

// 訂閱免冷卻釣魚是「插隊釣一竿」，原本的冷卻繼續跑，要講清楚免得玩家以為冷卻被重設。
function freeFishLine({
  usedFreeFish,
  freeFishLeft,
  freeFishLimit,
}: {
  usedFreeFish?: boolean;
  freeFishLeft?: number;
  freeFishLimit?: number;
}) {
  if (!usedFreeFish) return "";
  return `\n-# ⚡ 已用訂閱免冷卻釣魚（冷卻照跑）・今日還剩 **${freeFishLeft}**／${freeFishLimit} 次`;
}

function buildCooldownView({
  ownerId,
  location,
  readyAt,
  cdTickets,
  cdTicketUsedToday,
  cdTicketDailyLimit,
  cdTicketReductionMs,
  // 只有 fishService 回報「冷卻中且訂閱免冷卻次數已用完」時才會帶值；
  // 從 CD 縮短券／切換地點兩個快捷路徑進來的冷卻畫面沒有這個資訊，維持不顯示那一行。
  freeFishLimit = 0,
  notifyEnabled,
  rodKey,
  rodDurability,
  rodMaxDurability,
  rareBaitEnabled,
  rareBaitOwned,
}: {
  ownerId: string;
  location: string;
  readyAt: number;
  cdTickets: number;
  cdTicketUsedToday: number;
  cdTicketDailyLimit: number;
  cdTicketReductionMs: number;
  freeFishLimit?: number;
  notifyEnabled: boolean;
  rodKey: string;
  rodDurability: number | null;
  rodMaxDurability: number | null;
  rareBaitEnabled?: boolean;
  rareBaitOwned?: number;
}) {
  const readyEpoch = Math.floor(readyAt / 1000);
  const reductionMin = Math.max(1, Math.round((cdTicketReductionMs || 0) / 60000));
  const overDailyLimit =
    cdTicketDailyLimit > 0 && cdTicketUsedToday >= cdTicketDailyLimit;

  const curLoc: Partial<NonNullable<(typeof locationDefs)[string]>> =
    locationDefs[location] || locationDefs.stream || {};
  const curLocLabel = `${curLoc.emoji || "🏞️"} ${curLoc.name || location}`;

  const container = new ContainerBuilder()
    .setAccentColor(0x3498db)
    .addTextDisplayComponents(
      new TextDisplayBuilder().setContent(
        `# 🎣 釣竿還在等魚上鉤\n下次可釣魚：<t:${readyEpoch}:R>（<t:${readyEpoch}:t>）`,
      ),
    )
    .addSeparatorComponents(new SeparatorBuilder())
    .addTextDisplayComponents(
      new TextDisplayBuilder().setContent(
        rodDurabilityLine(rodKey, rodDurability, rodMaxDurability),
      ),
    )
    .addTextDisplayComponents(
      new TextDisplayBuilder().setContent(
        `📍 **下一竿地點**\n${curLocLabel}\n-# 用券歸零自動再釣會到這個地點，下方可切換`,
      ),
    );

  const locOptions = Object.entries(fishing?.locations || {}).map(([key, def]) => ({
    label: `${def.emoji || "🏞️"} ${def.name || key}`.slice(0, 100),
    value: key,
    default: key === location,
  }));
  if (locOptions.length > 1) {
    container.addActionRowComponents(
      new ActionRowBuilder<StringSelectMenuBuilder>().addComponents(
        new StringSelectMenuBuilder()
          .setCustomId(`${FISH_LOC_CHANGE_PREFIX}${ownerId}`)
          .setPlaceholder("切換下一竿地點…")
          .addOptions(locOptions.slice(0, 25)),
      ),
    );
  }

  if (freeFishLimit > 0) {
    container.addTextDisplayComponents(
      new TextDisplayBuilder().setContent(
        `-# ⚡ 訂閱免冷卻釣魚今日已用完（${freeFishLimit}/${freeFishLimit}），台灣時間 00:00 重置`,
      ),
    );
  }

  if (cdTickets > 0 && !overDailyLimit) {
    container.addSectionComponents(
      new SectionBuilder()
        .addTextDisplayComponents(
          new TextDisplayBuilder().setContent(
            `🎫 **CD 縮短券** ×${cdTickets}\n-# 立即 -${reductionMin} 分；冷卻歸零會自動再釣一次`,
          ),
        )
        .setButtonAccessory(
          new ButtonBuilder()
            .setCustomId(`${FISH_CD_TICKET_PREFIX}${ownerId}_${location || "stream"}`)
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
        "-# 🔔 想冷卻結束時收到提醒？用 `/設定 通知` 開啟釣魚到點通知。",
      ),
    );
  }

  // 冷卻中正好是決定下一竿要不要吃餌的時機，開關跟結果訊息同一顆。
  addRareBaitSection(container, ownerId, {
    enabled: rareBaitEnabled,
    owned: rareBaitOwned,
  });

  // 冷卻結束後可直接點此再釣一次；冷卻未到則會再次顯示這個畫面。
  container
    .addSeparatorComponents(new SeparatorBuilder())
    .addTextDisplayComponents(
      new TextDisplayBuilder().setContent(
        `-# 🎣 冷卻結束後（<t:${readyEpoch}:R>）點下方「再釣一次」即可繼續。`,
      ),
    )
    .addActionRowComponents(
      new ActionRowBuilder<ButtonBuilder>().addComponents(
        fishAgainButton(ownerId, location),
        new ButtonBuilder()
          .setCustomId(`fish_bag_${ownerId}`)
          .setLabel("查看背包")
          .setStyle(ButtonStyle.Secondary),
        fishBatchButton(ownerId, location),
      ),
    );

  return container;
}

async function dmRodLowDurability(
  interaction: CommandEntryInteraction,
  rodKey: string,
  durabilityAfter: number,
  level: "critical" | "low",
) {
  const critical = level === "critical";
  const container = new ContainerBuilder()
    .setAccentColor(critical ? 0xed4245 : 0xfaa61a)
    .addTextDisplayComponents(
      new TextDisplayBuilder().setContent(
        critical ? "### 🚨 釣竿快斷了！" : "### ⚠️ 釣竿耐久偏低"
      )
    )
    .addSeparatorComponents(new SeparatorBuilder())
    .addTextDisplayComponents(
      new TextDisplayBuilder().setContent(
        critical
          ? `你的 **${rodLabel(rodKey)}** 只剩 **${durabilityAfter}** 次耐久，下一次釣魚就會斷！`
          : `你的 **${rodLabel(rodKey)}** 耐久剩 **${durabilityAfter}** 次，差不多該準備了。`
      )
    )
    .addTextDisplayComponents(
      new TextDisplayBuilder().setContent(
        "-# 趁還沒斷，到 `/合成` 再做一支吧！"
      )
    );
  // /合成 在挖礦頻道桶，連結導到該頻道才能直接使用
  const channelId = commandChannelLinkId(interaction.guildId, "mining");
  if (interaction.guildId && channelId) {
    container.addActionRowComponents(
      new ActionRowBuilder<ButtonBuilder>().addComponents(
        new ButtonBuilder()
          .setStyle(ButtonStyle.Link)
          .setLabel("前往頻道使用 /合成")
          .setURL(`https://discord.com/channels/${interaction.guildId}/${channelId}`)
      )
    );
  }
  await interaction.user.send({
    components: [container],
    flags: MessageFlags.IsComponentsV2,
  });
}

async function executeFish(client: Client, interaction: CommandEntryInteraction, { location = "stream" } = {}) {
  try {
    const result = await fishService.fish(client, {
      userId: interaction.user.id,
      guildId: interaction.guildId as string,
      location,
      member: interaction.member,
      username: interaction.user.username,
    });

    if (!result.ok) {
      if (result.reason === "disabled") {
        return interaction.editReply("🔧 釣魚系統尚未啟動！");
      }
      if (result.reason === "cooldown") {
        const notifyState = await reminder.getState(client, {
          userId: interaction.user.id,
          guildId: interaction.guildId as string,
          type: "fish",
        });
        const container = buildCooldownView({
          ownerId: interaction.user.id,
          location,
          readyAt: result.readyAt,
          cdTickets: result.cdTickets,
          cdTicketUsedToday: result.cdTicketUsedToday,
          cdTicketDailyLimit: result.cdTicketDailyLimit,
          cdTicketReductionMs: result.cdTicketReductionMs,
          freeFishLimit: result.freeFishLimit,
          notifyEnabled: !!notifyState?.enabled,
          rodKey: result.rodKey,
          rodDurability: result.rodDurability,
          rodMaxDurability: result.rodMaxDurability,
          rareBaitEnabled: result.rareBaitEnabled,
          rareBaitOwned: result.rareBaitOwned,
        });
        return interaction.editReply({
          components: [container],
          flags: MessageFlags.IsComponentsV2,
        });
      }
      if (result.reason === "level_locked") {
        const locName = locationDefs[location]?.name || location;
        const container = new ContainerBuilder()
          .setAccentColor(0xe74c3c)
          .addTextDisplayComponents(
            new TextDisplayBuilder().setContent(
              `# 🔒 ${locName} 尚未解鎖`,
            ),
          )
          .addSeparatorComponents(new SeparatorBuilder())
          .addTextDisplayComponents(
            new TextDisplayBuilder().setContent(
              `**解鎖條件**\n${result.locDesc}\n**目前等級**\nLv.${result.current}`,
            ),
          )
          .addTextDisplayComponents(
            new TextDisplayBuilder().setContent(
              "-# 多打工、發言、聊聊天升等就能解鎖更高級的釣場～",
            ),
          );
        return interaction.editReply({
          components: [container],
          flags: MessageFlags.IsComponentsV2,
        });
      }
      if (result.reason === "dungeon_locked") {
        const locName = locationDefs[location]?.name || location;
        const container = new ContainerBuilder()
          .setAccentColor(0xe74c3c)
          .addTextDisplayComponents(
            new TextDisplayBuilder().setContent(
              `# 🔒 ${locName} 尚未解鎖`,
            ),
          )
          .addSeparatorComponents(new SeparatorBuilder())
          .addTextDisplayComponents(
            new TextDisplayBuilder().setContent(
              `**解鎖條件**\n${result.locDesc}\n**目前進度**\n地下城通關 ${result.current} / ${result.required} 次`,
            ),
          )
          .addTextDisplayComponents(
            new TextDisplayBuilder().setContent(
              "-# 多打地下城（`/地下城`）就能解鎖更高級的釣場～",
            ),
          );
        return interaction.editReply({
          components: [container],
          flags: MessageFlags.IsComponentsV2,
        });
      }
      if (result.reason === "fish_bag_full") {
        const container = new ContainerBuilder()
          .setAccentColor(0xe74c3c)
          .addTextDisplayComponents(
            new TextDisplayBuilder().setContent("# 🎣 魚袋滿了，釣不下了！"),
          )
          .addSeparatorComponents(new SeparatorBuilder())
          .addTextDisplayComponents(
            new TextDisplayBuilder().setContent(
              `**目前魚袋**：${result.used} / ${result.cap} 條（已滿）\n先賣掉一些魚，騰出空間再來釣。`,
            ),
          )
          .addTextDisplayComponents(
            new TextDisplayBuilder().setContent(
              "-# 到 `/背包` →「🎣 釣魚」點「賣全部」，或到 `/商店` 買背包擴充（一次擴礦石袋／魚袋／菜籃 各 +5）",
            ),
          );
        return interaction.editReply({
          components: [container],
          flags: MessageFlags.IsComponentsV2,
        });
      }
      return interaction.editReply("🔧 釣魚失敗，請稍後再試。");
    }

    const rodDef = result.rodDef || {};
    const rodLabelText = `${rodDef.emoji || "🎣"} ${rodDef.name || "竹釣竿"}`;
    const successPct = Math.round((result.successRate || 0) * 100);

    // ── 沒上鉤：魚跑了 ──
    if (!result.caught) {
      const failEpoch = Math.floor(result.newCooldownAt / 1000);
      const failMsgs = fishing.failMessages || ["魚跑掉了…"];
      const failMsg = failMsgs[Math.floor(Math.random() * failMsgs.length)];
      const failContainer = new ContainerBuilder()
        .setAccentColor(0x95a5a6)
        .addTextDisplayComponents(
          new TextDisplayBuilder().setContent(`# 🎣 ${failMsg}`)
        )
        .addSeparatorComponents(new SeparatorBuilder())
        .addTextDisplayComponents(
          new TextDisplayBuilder().setContent(
            `${result.locDef?.emoji || "🎣"} 釣魚地點：**${result.locDef?.name || location}**\n` +
              `🪝 使用釣竿：**${rodLabelText}**\n` +
              `🎯 本次成功率：**${successPct}%**` +
              (result.xpGained > 0 ? `\n⭐ 經驗值：**+${result.xpGained}**（練竿也有經驗）` : "")
          )
        )
        .addSeparatorComponents(new SeparatorBuilder())
        .addTextDisplayComponents(
          new TextDisplayBuilder().setContent(
            `⏱️ 下次可釣：<t:${failEpoch}:R>（<t:${failEpoch}:t>）${freeFishLine(result)}`
          )
        )
        .addTextDisplayComponents(
          new TextDisplayBuilder().setContent(
            "-# 💡 用更好的釣竿（/合成・/商店）或先吃 🍤 海鮮拼盤（/烹飪）能提升成功率與稀有度"
          )
        );

      if (result.foodBuffLines?.length) {
        failContainer.addTextDisplayComponents(
          new TextDisplayBuilder().setContent(
            `**🍽️ 食物加成**\n${result.foodBuffLines.join("\n")}`,
          ),
        );
      }

      if (result.droppedNetFragment) {
        failContainer.addTextDisplayComponents(
          new TextDisplayBuilder().setContent(
            `🕸️ **撿到 損壞的漁網碎片 ×1**（集 5 個可合成「撈網」）`,
          ),
        );
      }

      addRareBaitSection(failContainer, interaction.user.id, {
        enabled: result.rareBaitEnabled,
        owned: result.rareBaitOwned,
      });

      failContainer.addActionRowComponents(
        new ActionRowBuilder<ButtonBuilder>().addComponents(
          fishAgainButton(interaction.user.id, location),
          fishBatchButton(interaction.user.id, location),
        ),
      );

      await interaction.editReply({
        components: [failContainer],
        flags: MessageFlags.IsComponentsV2,
      });

      reminder.refreshIfEnabled(client, {
        userId: interaction.user.id,
        guildId: interaction.guildId as string,
        type: "fish",
        readyAt: result.newCooldownAt,
      }).catch(() => {});
      return;
    }

    // ── 釣到非魚的東西（垃圾 / 寶物）──
    if (result.nonFish) {
      const item = result.catchItem;
      const isTreasure = item.category === "treasure";
      const lootEpoch = Math.floor(result.newCooldownAt / 1000);
      const lootDura = rodDurabilityStatus(result);
      const lootContainer = new ContainerBuilder()
        .setAccentColor(isTreasure ? 0xf1c40f : 0xa9744f)
        .addTextDisplayComponents(
          new TextDisplayBuilder().setContent(
            isTreasure
              ? `# ${item.emoji || "💎"} 釣到寶了！**${item.name}**`
              : `# ${item.emoji || "🗑️"} 咦？釣到奇怪的東西…**${item.name}**`
          )
        );
      if (item.flavor) {
        lootContainer.addTextDisplayComponents(
          new TextDisplayBuilder().setContent(`-# ${item.flavor}`)
        );
      }
      lootContainer
        .addSeparatorComponents(new SeparatorBuilder())
        .addTextDisplayComponents(
          new TextDisplayBuilder().setContent(
            `${result.locDef?.emoji || "🎣"} 釣魚地點：**${result.locDef?.name || location}**\n` +
              `🪝 使用釣竿：**${rodLabelText}**${lootDura.text}\n` +
              `🎯 本次成功率：**${successPct}%**` +
              (result.xpGained > 0 ? `\n⭐ 經驗值：**+${result.xpGained}**` : "")
          )
        );
      if (result.materialReward) {
        lootContainer.addTextDisplayComponents(
          new TextDisplayBuilder().setContent(
            `🎁 **撈到 ${result.materialReward.emoji || "🎁"} ${result.materialReward.name} ×${result.materialReward.qty || 1}！**`
          )
        );
      } else {
        lootContainer.addTextDisplayComponents(
          new TextDisplayBuilder().setContent(
            isTreasure
              ? `💰 **變賣所得：+${(result.coinsAwarded || 0).toLocaleString()} 幣**`
              : `💰 廢品商收購：**+${(result.coinsAwarded || 0).toLocaleString()} 幣**`
          )
        );
      }
      lootContainer
        .addSeparatorComponents(new SeparatorBuilder())
        .addTextDisplayComponents(
          new TextDisplayBuilder().setContent(
            `⏱️ 下次可釣：<t:${lootEpoch}:R>（<t:${lootEpoch}:t>）${freeFishLine(result)}`
          )
        );

      if (result.rodBroke) {
        lootContainer.addTextDisplayComponents(
          new TextDisplayBuilder().setContent(
            "-# 🪝 你的釣竿斷了，已換回竹釣竿，快去 /合成 打造新的！"
          )
        );
      } else if (lootDura.warnLevel) {
        const warnLine = rodDurabilityWarnLine(
          result.rodKey,
          result.rodDurabilityAfter as number,
        );
        if (warnLine) {
          lootContainer.addTextDisplayComponents(new TextDisplayBuilder().setContent(warnLine));
        }
      }
      if (result.rodDurabilityWarnCrossed) {
        dmRodLowDurability(
          interaction,
          result.rodKey,
          result.rodDurabilityAfter as number,
          result.rodDurabilityWarnCrossed,
        ).catch(() => {});
      }

      addRareBaitSection(lootContainer, interaction.user.id, {
        enabled: result.rareBaitEnabled,
        owned: result.rareBaitOwned,
      });

      lootContainer.addActionRowComponents(
        new ActionRowBuilder<ButtonBuilder>().addComponents(
          fishAgainButton(interaction.user.id, location),
          new ButtonBuilder()
            .setCustomId(`fish_bag_${interaction.user.id}`)
            .setLabel("查看背包")
            .setStyle(ButtonStyle.Secondary),
          fishBatchButton(interaction.user.id, location),
        )
      );
      lootContainer.addTextDisplayComponents(
        new TextDisplayBuilder().setContent(
          `-# 累計釣魚 ${result.fishCountTotal} 次・釣竿越好、越容易撈到寶物`
        )
      );

      await interaction.editReply({
        components: [lootContainer],
        flags: MessageFlags.IsComponentsV2,
      });

      reminder.refreshIfEnabled(client, {
        userId: interaction.user.id,
        guildId: interaction.guildId as string,
        type: "fish",
        readyAt: result.newCooldownAt,
      }).catch(() => {});
      return;
    }

    const { fishDef, locDef, newCooldownAt } = result;
    const readyEpoch = Math.floor(newCooldownAt / 1000);

    const isEventFish = !!fishDef.event;
    const rarityColor = isEventFish
      ? 0xf1c40f
      : {
          普通: 0x7fb2d8,
          稀有: 0x5865f2,
          傳說: 0xff6b6b,
        }[fishDef.rarity || "普通"] ?? 0x7fb2d8;

    const qty = result.qty || 1;
    const { text: rodDuraText, warnLevel: rodWarnLevel } = rodDurabilityStatus(result);

    const container = new ContainerBuilder()
      .setAccentColor(rarityColor)
      .addTextDisplayComponents(
        new TextDisplayBuilder().setContent(
          isEventFish
            ? `# 🎉 限定！${fishDef.emoji || "🐟"} 釣到了 **${fishDef.name || result.fish}**${qty > 1 ? ` ×${qty}` : ""}！`
            : `# ${fishDef.emoji || "🐟"} 釣到了！**${fishDef.name || result.fish}**${qty > 1 ? ` ×${qty}` : ""}`
        )
      )
      .addSeparatorComponents(new SeparatorBuilder())
      .addTextDisplayComponents(
        new TextDisplayBuilder().setContent(
          `${locDef.emoji || "🎣"} 釣魚地點：**${locDef.name}**\n` +
            `🪝 使用釣竿：**${rodLabelText}**${rodDuraText}\n` +
            `🎯 本次成功率：**${successPct}%**\n` +
            `✨ 稀有度：**${fishDef.rarity || "普通"}**\n` +
            `💰 收購價：**${fishDef.price || 0} 幣**${qty > 1 ? `（共 ${(fishDef.price || 0) * qty} 幣）` : ""}` +
            (result.xpGained > 0 ? `\n⭐ 經驗值：**+${result.xpGained}**` : "")
        )
      )
      .addSeparatorComponents(new SeparatorBuilder())
      .addTextDisplayComponents(
        new TextDisplayBuilder().setContent(
          `⏱️ 下次可釣：<t:${readyEpoch}:R>（<t:${readyEpoch}:t>）${freeFishLine(result)}`
        )
      );

    if (result.bumperCatch) {
      container.addTextDisplayComponents(
        new TextDisplayBuilder().setContent(
          `🎉 **大豐收！** 一竿拉起 **${qty}** 條，多賺一條～`,
        ),
      );
    }

    if (result.usedRareBait) {
      container.addTextDisplayComponents(
        new TextDisplayBuilder().setContent(
          `🎏 用掉 **稀有魚餌** ×1（稀有魚偏移 +${fishing.rareBaitBonus ?? 1}）・剩 **${result.rareBaitOwned}** 個`,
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

    if (result.rodBroke) {
      container.addTextDisplayComponents(
        new TextDisplayBuilder().setContent(
          "-# 🪝 你的釣竿斷了，已換回竹釣竿，快去 /合成 打造新的！"
        )
      );
    } else if (rodWarnLevel) {
      const warnLine = rodDurabilityWarnLine(
        result.rodKey,
        result.rodDurabilityAfter as number,
      );
      if (warnLine) {
        container.addTextDisplayComponents(new TextDisplayBuilder().setContent(warnLine));
      }
    }

    if (result.rodDurabilityWarnCrossed) {
      dmRodLowDurability(
        interaction,
        result.rodKey,
        result.rodDurabilityAfter as number,
        result.rodDurabilityWarnCrossed,
      ).catch(() => {});
    }

    // 稀有副產物（例如熔岩湖撈到的月光露水）
    if (Array.isArray(result.rareDrops) && result.rareDrops.length > 0) {
      for (const drop of result.rareDrops) {
        container.addTextDisplayComponents(
          new TextDisplayBuilder().setContent(
            `✨ **意外發現**：${drop.emoji || "🎁"} ${drop.name || drop.item} ×1（可到 /農場 施肥用）`
          )
        );
      }
    }

    // 損壞漁網碎片掉落
    if (result.droppedNetFragment) {
      container.addTextDisplayComponents(
        new TextDisplayBuilder().setContent(
          `🕸️ **撿到 損壞的漁網碎片 ×1**（集 5 個可在工坊合成「撈網」+10% 釣魚成功率 / 3 次）`,
        ),
      );
    }
    // 撈網 buff 進行中
    if (result.netActive) {
      container.addTextDisplayComponents(
        new TextDisplayBuilder().setContent(
          (result.netUsesAfter || 0) > 0
            ? `-# 🕸️ 撈網生效中，剩餘 **${result.netUsesAfter}** 次`
            : "🕸️ **撈網用完了！** 這是最後一次，下一竿起沒有 +10% 成功率。\n-# 集 5 個損壞的漁網碎片可在工坊再合成一個。",
        ),
      );
    }

    // 如果這種魚有對應食譜，提示可以烹飪
    const matchedRecipe = Object.entries(recipeDefs).find(
      ([, r]) => r?.materials?.[result.fish] !== undefined
    );
    if (matchedRecipe) {
      container.addTextDisplayComponents(
        new TextDisplayBuilder().setContent(
          `-# 💡 可烹飪成 ${matchedRecipe[1]?.emoji} ${matchedRecipe[1]?.name}（/烹飪）`
        )
      );
    }

    // 魚袋快滿 / 超量提示（寬限期只提醒不擋）
    const fishBagWarn = bagStatusLine({
      label: "魚袋",
      used: result.fishBagUsed,
      cap: result.fishBagCap,
      enforceAt: fishing.bagLimitEnforceAt,
      sellHint: "到 `/背包` 賣魚",
    });
    if (fishBagWarn) {
      container.addTextDisplayComponents(
        new TextDisplayBuilder().setContent(fishBagWarn)
      );
    }

    const userId = interaction.user.id;
    addRareBaitSection(container, userId, {
      enabled: result.rareBaitEnabled,
      owned: result.rareBaitOwned,
    });

    // 快捷操作按鈕：再釣一次 + 查看魚袋（賣魚統一到 /背包，避免一鍵誤賣）
    container.addActionRowComponents(
      new ActionRowBuilder<ButtonBuilder>().addComponents(
        fishAgainButton(userId, location),
        new ButtonBuilder()
          .setCustomId(`fish_bag_${userId}`)
          .setLabel("查看背包")
          .setStyle(ButtonStyle.Secondary),
        fishBatchButton(userId, location),
      )
    );

    const notifyState = await reminder.getState(client, {
      userId: interaction.user.id,
      guildId: interaction.guildId as string,
      type: "fish",
    });
    const notifyEnabled = !!notifyState?.enabled;
    if (!notifyEnabled) {
      container.addTextDisplayComponents(
        new TextDisplayBuilder().setContent(
          "-# 🔔 想冷卻結束時收到提醒？用 `/設定 通知` 開啟釣魚到點通知。",
        ),
      );
    }

    container.addTextDisplayComponents(
      new TextDisplayBuilder().setContent(
        `-# 累計釣魚 ${result.fishCountTotal} 次`
      )
    );

    await interaction.editReply({
      components: [container],
      flags: MessageFlags.IsComponentsV2,
    });

    // 活動任務 hook：釣魚計數（可鎖定特定魚種）＋限定魚計數。以釣到的數量推進。
    const questCtx = {
      interaction,
      user: interaction.user,
      userId: interaction.user.id,
      guildId: interaction.guildId as string,
      member: interaction.member,
      username: interaction.user.username,
    };
    const caughtQty = result.qty || 1;
    const fishHooks = [
      { questId: "daily_cd_fish", delta: caughtQty },
      { questId: "weekly_cd_fish", delta: caughtQty },
    ];
    fishHooks.push(
      ...eventEngine
        .getEventQuestHooksByType("fish_count", { fish: result.fish })
        .map((h) => ({ ...h, delta: (h.delta ?? 1) * caughtQty })),
    );
    if (fishDef.event) {
      fishHooks.push(
        ...eventEngine
          .getEventQuestHooksByType("event_fish_count", {})
          .map((h) => ({ ...h, delta: (h.delta ?? 1) * caughtQty })),
      );
    }
    if (fishHooks.length) {
      applyQuestHooks(client, questCtx, fishHooks).catch(() => {});
    }

    // 冷卻提醒：只有已啟用通知的玩家才更新
    reminder.refreshIfEnabled(client, {
      userId: interaction.user.id,
      guildId: interaction.guildId as string,
      type: "fish",
      readyAt: newCooldownAt,
    }).catch(() => {});
  } catch (error) {
    logger.error(`/釣魚:\n${error}\n${errStack(error)}`);
    await interaction.editReply("🔧 釣魚失敗，請呼叫舒舒！").catch(() => {});
  }
}

// 連續釣魚「進行中」畫面：每跑幾竿刷新一次，讓玩家即時看到過程（節流由呼叫端控制）。
function buildFishProgressView(p: FishProgress, steps: FishBatchStep[]) {
  const recent = steps.slice(-6).map((s) => {
    if (s.kind === "fail") return `${s.n}. 💨 跑掉了`;
    if (s.kind === "loot") return `${s.n}. ${s.emoji || "🎁"} ${s.name || "雜物"}`;
    return `${s.n}. ${s.emoji || "🐟"} ${s.name}${(s.qty ?? 0) > 1 ? ` ×${s.qty}` : ""}`;
  });
  return new ContainerBuilder()
    .setAccentColor(0x3498db)
    .addTextDisplayComponents(
      new TextDisplayBuilder().setContent(
        `# 🎣 連續釣魚中…（${p.performed}/${p.requested}）`,
      ),
    )
    .addSeparatorComponents(new SeparatorBuilder())
    .addTextDisplayComponents(
      new TextDisplayBuilder().setContent(`**最近**\n${recent.join("\n")}`),
    )
    .addTextDisplayComponents(
      new TextDisplayBuilder().setContent(
        `上鉤 ${p.caught}・跑掉 ${p.failed}\n🎫 已用券 ×${p.ticketsSpent}\n-# 🎣 釣魚中，請稍候…`,
      ),
    );
}

// 執行連續釣魚並呈現匯總結果。假設 interaction 已 deferReply（公開）。
async function runFishBatch(
  client: Client,
  interaction: CommandEntryInteraction,
  { location = "stream", count }: { location?: string; count?: number },
) {
  try {
    const progressSteps: FishBatchStep[] = [];
    let lastEditAt = 0;
    const PROGRESS_THROTTLE_MS = 900;
    const onProgress = async (p: FishProgress) => {
      if (p.step) progressSteps.push(p.step);
      const nowMs = Date.now();
      if (nowMs - lastEditAt < PROGRESS_THROTTLE_MS) return;
      lastEditAt = nowMs;
      await interaction
        .editReply({
          components: [buildFishProgressView(p, progressSteps)],
          flags: MessageFlags.IsComponentsV2,
        })
        .catch(() => {});
    };

    const result = await fishService.fishBatch(client, {
      userId: interaction.user.id,
      guildId: interaction.guildId as string,
      location,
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
      if (result.reason === "location_locked") {
        const c = new ContainerBuilder()
          .setAccentColor(0xe74c3c)
          .addTextDisplayComponents(
            new TextDisplayBuilder().setContent(`# 🔒 ${result.locName} 尚未解鎖`),
          )
          .addSeparatorComponents(new SeparatorBuilder())
          .addTextDisplayComponents(
            new TextDisplayBuilder().setContent(
              `**解鎖條件**\n${result.locDesc}\n-# 先解鎖這個釣場再連續釣魚～`,
            ),
          );
        return interaction.editReply({ components: [c], flags: MessageFlags.IsComponentsV2 });
      }
      if (result.reason === "cooldown_no_ticket") {
        return interaction.editReply({
          components: [buildBatchNoTicketView(result.free)],
          flags: MessageFlags.IsComponentsV2,
        });
      }
      if (result.reason === "low_durability" && result.rod) {
        const rd = rodDefs[result.rod] || {};
        const preview = await mineService
          .getRodRepairPreview(client, {
            userId: interaction.user.id,
            guildId: interaction.guildId as string,
          })
          .catch(() => null);
        const c = new ContainerBuilder()
          .setAccentColor(0xe74c3c)
          .addTextDisplayComponents(
            new TextDisplayBuilder().setContent("# 🛡️ 釣竿快斷了，先修一下"),
          )
          .addSeparatorComponents(new SeparatorBuilder())
          .addTextDisplayComponents(
            new TextDisplayBuilder().setContent(
              `你的 **${rd.name || result.rod}** 只剩 1 次耐久，連續釣魚不會硬釣到它斷掉退回竹釣竿。`,
            ),
          )
          .addTextDisplayComponents(
            new TextDisplayBuilder().setContent(
              preview?.tool && !preview.tool.blocked
                ? "-# 用背包材料或手上的維修工具直接修，或手動釣最後一竿再合成新的。"
                : "-# 用背包材料直接修，或手動釣最後一竿再合成新的。",
            ),
          );
        addRodRepairSection(c, interaction.user.id, location, preview);
        return interaction.editReply({ components: [c], flags: MessageFlags.IsComponentsV2 });
      }
      if (result.reason === "disabled") {
        return interaction.editReply("🔧 釣魚系統尚未啟動！");
      }
      return interaction.editReply("🔧 連續釣魚失敗，請稍後再試。");
    }

    const readyEpoch = Math.floor(result.newCooldownAt / 1000);
    const locDef = result.locDef || {};

    const fishEntries = Object.values(result.fishByType);
    const fishSummary = fishEntries.length
      ? fishEntries.map((f) => `${f.emoji || "🐟"} ${f.name} ×${f.qty}`).join("、")
      : "這批沒釣到魚";

    const title = result.stoppedEarly
      ? `🎣 連續釣魚中止（釣了 ${result.performed} 竿）`
      : `🎣 連續釣魚 ×${result.performed} 完成`;

    const container = new ContainerBuilder()
      .setAccentColor(result.legendaryCount > 0 ? 0xff6b6b : 0x3498db)
      .addTextDisplayComponents(
        new TextDisplayBuilder().setContent(
          `# ${title}\n${locDef.emoji || "🏞️"} 地點：**${locDef.name || location}**・共下 **${result.performed}** 竿` +
            (result.performed < result.requested
              ? `（原想釣 ${result.requested} 竿，受券數/上限限制）`
              : ""),
        ),
      )
      .addSeparatorComponents(new SeparatorBuilder())
      .addTextDisplayComponents(
        new TextDisplayBuilder().setContent(
          `**這批釣到**\n${fishSummary}\n-# 上鉤 ${result.caught} 竿・跑掉 ${result.failed} 竿`,
        ),
      );

    if (result.coinsAwarded > 0 || result.lootItems.length > 0) {
      const lootNames = result.lootItems.length
        ? `${result.lootItems.join("、")}`
        : "雜物";
      container.addTextDisplayComponents(
        new TextDisplayBuilder().setContent(
          `🎁 **釣到雜物 / 寶物**：${lootNames}` +
            (result.coinsAwarded > 0
              ? ` → 變賣 **+${result.coinsAwarded.toLocaleString()}** 幣`
              : ""),
        ),
      );
    }

    const materialEntries = Object.values(result.materials);
    if (materialEntries.length > 0) {
      container.addTextDisplayComponents(
        new TextDisplayBuilder().setContent(
          `🎣 **撈到材料**：${materialEntries
            .map((m) => `${m.emoji || "🎁"} ${m.name} ×${m.qty}`)
            .join("、")}`,
        ),
      );
    }

    const rareEntries = Object.values(result.rareDrops);
    if (rareEntries.length > 0) {
      container.addTextDisplayComponents(
        new TextDisplayBuilder().setContent(
          `✨ **意外發現**：${rareEntries
            .map((d) => `${d.emoji || "🎁"} ${d.name} ×${d.qty}`)
            .join("、")}`,
        ),
      );
    }

    if (result.netFragments > 0) {
      container.addTextDisplayComponents(
        new TextDisplayBuilder().setContent(
          `🕸️ **撿到 損壞的漁網碎片 ×${result.netFragments}**（集 5 個可合成「撈網」）`,
        ),
      );
    }

    if (result.rareBaitUsed > 0) {
      container.addTextDisplayComponents(
        new TextDisplayBuilder().setContent(
          `🎏 **用掉稀有魚餌 ×${result.rareBaitUsed}**（稀有魚偏移 +${fishing.rareBaitBonus ?? 1}）・剩 **${result.rareBaitOwned}** 個`,
        ),
      );
    }

    container.addTextDisplayComponents(
      new TextDisplayBuilder().setContent(
        `**消耗 CD 縮短券**\n×${result.ticketsSpent}`,
      ),
    );

    if (result.freeFishesSpent > 0) {
      container.addTextDisplayComponents(
        new TextDisplayBuilder().setContent(
          `-# ⚡ 其中 ${result.freeFishesSpent} 竿用訂閱免冷卻次數，沒花到券`,
        ),
      );
    }

    if (result.stoppedNoTicket) {
      container.addTextDisplayComponents(
        new TextDisplayBuilder().setContent(
          (result.freeExhausted
            ? `-# 🎫 訂閱免冷卻次數用完、券也不夠了，連續釣魚在第 ${result.performed} 竿後停止。到 \`/商店\` 補券再來。`
            : `-# 🎫 券不夠了，連續釣魚在第 ${result.performed} 竿後停止。到 \`/商店\` 補券再來。`),
        ),
      );
    }

    if (result.lowDurabilityRod) {
      const rd = rodDefs[result.lowDurabilityRod] || {};
      container.addTextDisplayComponents(
        new TextDisplayBuilder().setContent(
          `-# 🛡️ **${rd.name || result.lowDurabilityRod}** 只剩 1 次耐久，為避免斷裂退回竹釣竿，連續釣魚已在斷掉前停止。用下面的按鈕直接修，或手動釣最後一竿。`,
        ),
      );
    } else if (result.rodBrokeFrom) {
      const brokeDef = rodDefs[result.rodBrokeFrom] || {};
      container.addTextDisplayComponents(
        new TextDisplayBuilder().setContent(
          `-# 💔 第 ${result.performed} 竿時，你的 ${brokeDef.name || result.rodBrokeFrom} 斷了、已換回竹釣竿，連續釣魚提前結束。`,
        ),
      );
    } else if (result.rod && result.rod !== "bamboo" && typeof result.rodDurabilityAfter === "number") {
      container.addTextDisplayComponents(
        new TextDisplayBuilder().setContent(
          rodDurabilityWarnLine(result.rod, result.rodDurabilityAfter) ||
            `**釣竿耐久**\n${rodLabel(result.rod)} 剩 ${result.rodDurabilityAfter} 次`,
        ),
      );
    }

    container
      .addSeparatorComponents(new SeparatorBuilder())
      .addTextDisplayComponents(
        new TextDisplayBuilder().setContent(
          `**下次可釣魚**\n<t:${readyEpoch}:R>（<t:${readyEpoch}:t>）\n**累積釣魚**\n${result.fishCountTotal.toLocaleString()} 次` +
            (result.xpGained > 0 ? `\n⭐ 經驗值 **+${result.xpGained}**` : ""),
        ),
      );

    if (result.stoppedLowDurability) {
      const preview = await mineService
        .getRodRepairPreview(client, {
          userId: interaction.user.id,
          guildId: interaction.guildId as string,
        })
        .catch(() => null);
      addRodRepairSection(container, interaction.user.id, location, preview);
    }

    addRareBaitSection(container, interaction.user.id, {
      enabled: result.rareBaitEnabled,
      owned: result.rareBaitOwned,
    });

    container.addActionRowComponents(
      new ActionRowBuilder<ButtonBuilder>().addComponents(
        new ButtonBuilder()
          .setCustomId(`fish_bag_${interaction.user.id}`)
          .setLabel("查看背包")
          .setEmoji("🎒")
          .setStyle(ButtonStyle.Secondary),
      ),
    );

    await interaction.editReply({
      components: [container],
      flags: MessageFlags.IsComponentsV2,
    });

    // 每日／週常釣魚計數 + 活動任務 hook：以整批各魚種釣到的數量推進（比照連續挖礦 mine.js）。
    const batchHooks: QuestHook[] = [];
    let batchCaught = 0;
    for (const [fishKey, info] of Object.entries(result.fishByType || {})) {
      const c = info.qty || 0;
      if (c <= 0) continue;
      batchCaught += c;
      for (const h of eventEngine.getEventQuestHooksByType("fish_count", { fish: fishKey })) {
        batchHooks.push({ ...h, delta: (h.delta ?? 1) * c });
      }
      if (eventEngine.resolveFishDef(fishKey)?.event) {
        for (const h of eventEngine.getEventQuestHooksByType("event_fish_count", {})) {
          batchHooks.push({ ...h, delta: (h.delta ?? 1) * c });
        }
      }
    }
    if (batchCaught > 0) {
      batchHooks.unshift(
        { questId: "daily_cd_fish", delta: batchCaught },
        { questId: "weekly_cd_fish", delta: batchCaught },
      );
    }
    if (batchHooks.length) {
      applyQuestHooks(
        client,
        {
          interaction,
          user: interaction.user,
          userId: interaction.user.id,
          guildId: interaction.guildId as string,
          member: interaction.member,
          username: interaction.user.username,
        },
        batchHooks,
      ).catch(() => {});
    }

    reminder
      .refreshIfEnabled(client, {
        userId: interaction.user.id,
        guildId: interaction.guildId as string,
        type: "fish",
        readyAt: result.newCooldownAt,
      })
      .catch(() => {});
  } catch (error) {
    logger.error(`連續釣魚:\n${error}\n${errStack(error)}`);
    await interaction.editReply("🔧 連續釣魚失敗，請呼叫舒舒！").catch(() => {});
  }
}

const command: BibiCommand = {
  data: new SlashCommandBuilder()
    .setName("釣魚")
    .setDescription("去釣魚！釣到的魚可賣錢或烹飪成強力食物 buff 🎣")
    .setContexts(InteractionContextType.Guild)
    .addStringOption((o) =>
      o
        .setName("地點")
        .setDescription("釣魚地點（不選則沿用上次地點，首次為溪流）")
        .setRequired(false)
        .addChoices(...locationChoices())
    ),

  run: async (client, interaction) => {
    await interaction.deferReply();
    let location = interaction.options.getString("地點");
    if (!location) {
      const profile = await fishService.getFishingProfile(
        client,
        interaction.user.id,
        interaction.guildId as string,
      );
      location = profile?.last_fish_location || "stream";
    }
    if (!locationDefs[location]) location = "stream";
    return executeFish(client, interaction, { location });
  },
};

export = Object.assign(command, {
  FISH_CD_TICKET_PREFIX,
  parseFishCdTicketId,
  FISH_LOC_CHANGE_PREFIX,
  parseFishLocChangeId,
  FISH_AGAIN_PREFIX,
  parseFishAgainId,
  buildCooldownView,
  executeFish,
  FISH_BATCH_PREFIX,
  parseFishBatchId,
  FISH_BATCH_MODAL_PREFIX,
  parseFishBatchModalId,
  buildBatchCountModal,
  buildBatchLockedView,
  buildBatchNoTicketView,
  batchUnlockLevel,
  runFishBatch,
  FISH_BATCH_REPAIR_PREFIX,
  parseFishBatchRepairId,
  FISH_BATCH_TOOL_REPAIR_PREFIX,
  parseFishBatchToolRepairId,
  FISH_BAIT_AUTO_PREFIX,
  parseFishBaitAutoId,
  rareBaitToggleLabel,
});
