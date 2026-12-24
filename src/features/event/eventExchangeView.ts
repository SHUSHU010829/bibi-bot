import "colors";
import {  ContainerBuilder,
  TextDisplayBuilder,
  SeparatorBuilder,
  ButtonBuilder,
  ButtonStyle,
  ActionRowBuilder,
  StringSelectMenuBuilder,
  StringSelectMenuOptionBuilder,
  ModalBuilder,
  TextInputBuilder,
  TextInputStyle,
  MessageFlags,
} from "discord.js";
import * as eventExchangeService from "./eventExchangeService";
import type { DecoratedExchange } from "./eventExchangeService";
import * as eventEngine from "./eventEngine";
import type { EventExchangeReward } from "./eventEngine";

export const EXCHANGE_BTN_PREFIX = "evt_exch_";
export const EXCHANGE_ALL_BTN_PREFIX = "evt_exchall_";
export const EXCHANGE_QTY_BTN_PREFIX = "evt_exchqty_";
export const EXCHANGE_QTY_MODAL_PREFIX = "evt_exchqtym_";
export const FISH_SELECT_PREFIX = "evtxfish_";
export const ALL_FISH = "all";
interface CostKind {
  key: string;
  name: string;
  emoji: string;
}

const MAX_ITEMS = 5; // 元件上限保護：每項 5 元件（文字 + 列 + 3 鈕）+ 標題/下拉/提示約 10，5 項約 35 < 40

export function rewardLabel(reward?: EventExchangeReward | null) {
  switch (reward?.type) {
    case "coins":
      return `🪙 ${Number(reward.qty || 0).toLocaleString()} 幣`;
    case "cdTicket":
      return `🎫 CD 縮短券 ×${reward.qty}`;
    case "batchPass":
      return `🎟️ 連續通行證 ×${reward.qty}`;
    case "title":
      return `🏅 稱號「${eventExchangeService.titleName(reward.titleId)}」`;
    case "ore": {
      const def = eventEngine.resolveOreDef(reward.oreKey);
      return `${def?.emoji || "⛏️"} ${def?.name || reward.oreKey} ×${reward.qty}`;
    }
    case "backpackItem": {
      const def = eventExchangeService.backpackItemDef(reward.itemKey);
      return `${def.emoji} ${def.name} ×${reward.qty}`;
    }
    default:
      return "獎勵";
  }
}

function itemLine(x: DecoratedExchange) {
  const limitText =
    x.limit > 0 ? `每人上限 ${x.limit}・已兌換 ${x.used}` : "無兌換次數限制";
  const deadlineText = x.exchangeEndMs
    ? `・兌換至 <t:${Math.floor(x.exchangeEndMs / 1000)}:f>`
    : "";
  const ownedText =
    x.owned >= x.cost.qty
      ? `你有 ${x.owned}`
      : `你有 ${x.owned}・還差 ${x.cost.qty - x.owned}`;
  return (
    `### ${x.emoji || "🎁"} ${x.name}\n` +
    (x.desc ? `-# ${x.desc}\n` : "") +
    `花費：**${x.costItem.emoji} ${x.costItem.name} ×${x.cost.qty}**（${ownedText}）\n` +
    `-# ${limitText}${deadlineText}`
  );
}

function itemButton(ownerId: string, x: DecoratedExchange) {
  const btn = new ButtonBuilder().setCustomId(`${EXCHANGE_BTN_PREFIX}${ownerId}_${x.id}`);
  if (x.soldOut) {
    return btn.setLabel("已達上限").setStyle(ButtonStyle.Secondary).setDisabled(true);
  }
  return btn
    .setLabel(x.affordable ? "兌換 ×1" : `需要 ×${x.cost.qty}`)
    .setEmoji(x.affordable ? "✅" : x.costItem.emoji)
    .setStyle(x.affordable ? ButtonStyle.Success : ButtonStyle.Secondary)
    .setDisabled(!x.affordable);
}

// 可換 2 份以上才給「全部換」，稱號只能換一份不給。
function itemAllButton(ownerId: string, x: DecoratedExchange) {
  if (x.maxTimes < 2 || x.reward?.type === "title") return null;
  return new ButtonBuilder()
    .setCustomId(`${EXCHANGE_ALL_BTN_PREFIX}${ownerId}_${x.id}`)
    .setLabel(`全部換 ×${x.maxTimes}（花 ${x.maxTimes * x.cost.qty} ${x.costItem.unit}）`)
    .setEmoji("⚡")
    .setStyle(ButtonStyle.Primary);
}

function itemActionRow(ownerId: string, x: DecoratedExchange) {
  const row = new ActionRowBuilder<ButtonBuilder>().addComponents(itemButton(ownerId, x));
  const allBtn = itemAllButton(ownerId, x);
  if (allBtn) {
    row.addComponents(
      new ButtonBuilder()
        .setCustomId(`${EXCHANGE_QTY_BTN_PREFIX}${ownerId}_${x.id}`)
        .setLabel("自訂數量")
        .setEmoji("✏️")
        .setStyle(ButtonStyle.Secondary),
      allBtn,
    );
  }
  return row;
}

export function buildQtyModal(ownerId: string, x: DecoratedExchange) {
  const { costItem, maxTimes } = x;
  return new ModalBuilder()
    .setCustomId(`${EXCHANGE_QTY_MODAL_PREFIX}${ownerId}_${x.id}`)
    .setTitle(`兌換 ${x.name}`.slice(0, 45))
    .addComponents(
      new ActionRowBuilder<TextInputBuilder>().addComponents(
        new TextInputBuilder()
          .setCustomId("qty")
          .setLabel(`要換幾份？（最多 ${maxTimes} 份）`.slice(0, 45))
          .setStyle(TextInputStyle.Short)
          .setRequired(true)
          .setMaxLength(9)
          .setPlaceholder(
            `每份 ${costItem.qty} ${costItem.unit}${costItem.name}，你有 ${x.owned} ${costItem.unit}`.slice(0, 100),
          ),
      ),
    );
}

// 從兌換項目中抓出「不同的成本物品」，供下拉選單切換顯示。
function costKinds(items: DecoratedExchange[]): CostKind[] {
  const seen = new Map<string, CostKind>();
  for (const x of items) {
    const { key, name, emoji } = x.costItem;
    if (!seen.has(key)) seen.set(key, { key, name, emoji });
  }
  return [...seen.values()];
}

function fishSelectRow(ownerId: string, species: CostKind[], selectedFish: string) {
  const menu = new StringSelectMenuBuilder()
    .setCustomId(`${FISH_SELECT_PREFIX}${ownerId}`)
    .setPlaceholder("依花費物品篩選兌換項目");
  menu.addOptions(
    new StringSelectMenuOptionBuilder()
      .setLabel("全部")
      .setEmoji("🎁")
      .setValue(ALL_FISH)
      .setDefault(selectedFish === ALL_FISH),
    ...species.map((s) =>
      new StringSelectMenuOptionBuilder()
        .setLabel(s.name)
        .setEmoji(s.emoji)
        .setValue(s.key)
        .setDefault(selectedFish === s.key),
    ),
  );
  return new ActionRowBuilder<StringSelectMenuBuilder>().addComponents(menu);
}

// 組兌換所面板。banner：兌換成功後置頂的一行提示（可省略）。
// selectedFish：目前選中的成本物品（"all" 或魚 / 礦石 key），決定顯示哪些兌換項目。
export function buildExchangeView({
  ownerId,
  active,
  items,
  banner = null,
  selectedFish = ALL_FISH,
}: {
  ownerId: string;
  active: boolean;
  items: DecoratedExchange[];
  banner?: string | null;
  selectedFish?: string;
}) {
  const container = new ContainerBuilder().setAccentColor(active ? 0xf1c40f : 0x95a5a6);

  if (banner) {
    container
      .addTextDisplayComponents(new TextDisplayBuilder().setContent(banner))
      .addSeparatorComponents(new SeparatorBuilder());
  }

  container.addTextDisplayComponents(
    new TextDisplayBuilder().setContent("## 🎁 限定兌換所"),
  );

  if (!active || items.length === 0) {
    container
      .addTextDisplayComponents(
        new TextDisplayBuilder().setContent("目前沒有進行中的限定兌換活動。"),
      )
      .addTextDisplayComponents(
        new TextDisplayBuilder().setContent(
          "-# 活動開跑時，活動限定的魚或礦石就能來這裡換 CD 券、通行證、金幣與限定稱號。",
        ),
      );
    return { components: [container], flags: MessageFlags.IsComponentsV2 as const };
  }

  const species = costKinds(items);
  // 選中的物品已不在清單（活動換檔）時退回「全部」，避免顯示空清單。
  const activeFish =
    selectedFish !== ALL_FISH && species.some((s) => s.key === selectedFish)
      ? selectedFish
      : ALL_FISH;
  const filtered =
    activeFish === ALL_FISH ? items : items.filter((x) => x.costItem.key === activeFish);

  container.addTextDisplayComponents(
    new TextDisplayBuilder().setContent("-# 用活動限定物品兌換限定獎勵，換完不補！"),
  );

  // 兩種以上成本物品才給下拉選單（只有一種切了也沒差）。
  if (species.length >= 2) {
    container.addActionRowComponents(fishSelectRow(ownerId, species, activeFish));
  }

  container.addSeparatorComponents(new SeparatorBuilder());

  const shown = filtered.slice(0, MAX_ITEMS);
  for (const x of shown) {
    container
      .addTextDisplayComponents(new TextDisplayBuilder().setContent(itemLine(x)))
      .addActionRowComponents(itemActionRow(ownerId, x));
  }
  if (filtered.length > shown.length) {
    container.addTextDisplayComponents(
      new TextDisplayBuilder().setContent(
        `-# 還有 ${filtered.length - shown.length} 項未顯示，用上方下拉選單依花費物品篩選查看。`,
      ),
    );
  }
  if (shown.some((x) => itemAllButton(ownerId, x))) {
    container.addTextDisplayComponents(
      new TextDisplayBuilder().setContent(
        "-# ⚡ 全部換＝用手上的限定物品一次換到上限；想留一些換別的就按「自訂數量」。",
      ),
    );
  }

  return { components: [container], flags: MessageFlags.IsComponentsV2 as const };
}

const EXCHANGE_ACTIONS = [
  { prefix: EXCHANGE_BTN_PREFIX, action: "one" },
  { prefix: EXCHANGE_ALL_BTN_PREFIX, action: "all" },
  { prefix: EXCHANGE_QTY_BTN_PREFIX, action: "openQty" },
  { prefix: EXCHANGE_QTY_MODAL_PREFIX, action: "submitQty" },
] as const;

export function parseExchangeId(customId: string) {
  const match = EXCHANGE_ACTIONS.find((a) => customId.startsWith(a.prefix));
  if (!match) return null;
  const rest = customId.slice(match.prefix.length);
  const idx = rest.indexOf("_");
  if (idx < 0) return null;
  return { ownerId: rest.slice(0, idx), exchangeId: rest.slice(idx + 1), action: match.action };
}

export function parseFishSelectId(customId: string) {
  if (!customId.startsWith(FISH_SELECT_PREFIX)) return null;
  const ownerId = customId.slice(FISH_SELECT_PREFIX.length);
  if (!ownerId) return null;
  return { ownerId };
}
