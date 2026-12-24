import {
  SlashCommandBuilder,
  ContainerBuilder,
  TextDisplayBuilder,
  SeparatorBuilder,
  ActionRowBuilder,
  ButtonBuilder,
  ButtonStyle,
  ModalBuilder,
  TextInputBuilder,
  TextInputStyle,
  MessageFlags,
  InteractionContextType,
} from "discord.js";

import { mining, fishing, farming } from "../../config";
import { getOrCreate } from "../../features/mining/miningProfile";
import orePriceEngine = require("../../features/oreMarket/orePriceEngine");
import eventEngine = require("../../features/event/eventEngine");
import grantCoins = require("../../features/economy/grantCoins");
import applyQuestHooks = require("../../features/quests/applyQuestHooks");
import {
  getSellableItem,
  sellableChoices,
  SELL_MODAL_OPEN_PREFIX,
  SELL_MODAL_QTY_PREFIX,
} from "../../features/shop/sellableItems";
import type { SellItemType } from "../../features/shop/sellableItems";
import { COIN_EMOJI } from "../../constants/coin";
import type { Choice } from "../../utils/choiceInput";
import type { BibiCommand, CommandEntryInteraction } from "../../types/command";
import { errStack } from "../../utils/errorInfo";
import type {
  ChatInputCommandInteraction,
  Client,
  ModalSubmitInteraction,
} from "discord.js";
import type { UpdateFilter } from "mongodb";
import type { MiningProfileDoc } from "../../types/db";
import logger = require("../../utils/logger");
import { applySellTaper, quoteSellTaper, type TaperQuote } from "../../features/town/sellTaper";

const SELL_CONFIRM_PREFIX = "sellc_ok_";
const SELL_CANCEL_PREFIX = "sellc_no_";

const TYPE_UNIT = { ore: "顆", fish: "條", veggie: "個", item: "個" };

function sellChoices() {
  const choices: Choice[] = [];
  for (const [key, def] of Object.entries(eventEngine.getAllOreDefs())) {
    if (!def.price) continue;
    choices.push({ name: `${def.name}（礦石）`, value: `ore:${key}` });
  }
  for (const [key, def] of Object.entries(fishing?.fish || {})) {
    choices.push({ name: `${def.name}（魚類）`, value: `fish:${key}` });
  }
  for (const [key, def] of Object.entries(farming?.crops || {})) {
    choices.push({ name: `${def.name}（農產品）`, value: `veggie:${key}` });
  }
  choices.push(...sellableChoices());
  return choices.slice(0, 25);
}

// config 的查表物件在 JSON 推論下是逐鍵的字面值型別，但這裡的 key 來自選單 value，
// 所以查表時統一當 Record 看（不放寬 config 自己的型別）。
type OreDef = (typeof mining.ores)[keyof typeof mining.ores];
type FishDef = NonNullable<typeof fishing.fish>[keyof NonNullable<typeof fishing.fish>];
type CropDef = NonNullable<typeof farming.crops>[keyof NonNullable<typeof farming.crops>];

/** 一筆待賣的指定：數量 null 代表「全部」 */
interface SellTarget {
  userId: string;
  guildId: string;
  itemType: SellItemType;
  itemKey: string;
  qtyArg?: number | null;
}

/** previewSell 成功時的那一支（含金額、數量與要顯示的字串） */
type SellPreview = Extract<Awaited<ReturnType<typeof previewSell>>, { ok: true }>;

/** 道具分支專屬：只有它會帶要扣的 profile 欄位名 */
type ItemSellPreview = Extract<SellPreview, { sellField: string }>;

function trendLabel(price: number, base: number) {
  if (!base) return "";
  const pct = Math.round((price / base - 1) * 100);
  return pct > 0 ? ` ▲+${pct}%` : pct < 0 ? ` ▼${pct}%` : " ▬";
}

function errorContainer(title: string, detail: string | null, hint?: string) {
  const c = new ContainerBuilder()
    .setAccentColor(0xe74c3c)
    .addTextDisplayComponents(new TextDisplayBuilder().setContent(`# ${title}`));
  if (detail) {
    c.addSeparatorComponents(new SeparatorBuilder())
      .addTextDisplayComponents(new TextDisplayBuilder().setContent(detail));
  }
  if (hint) {
    c.addTextDisplayComponents(new TextDisplayBuilder().setContent(`-# ${hint}`));
  }
  return c;
}

async function previewSell(
  client: Client,
  { userId, guildId, itemType, itemKey, qtyArg }: SellTarget,
) {
  if (itemType === "ore") {
    if (!mining?.enabled) {
      return { ok: false as const, error: errorContainer("🔧 挖礦系統尚未啟動", null, "請稍後再試或聯絡管理員") };
    }
    const def =
      eventEngine.resolveOreDef(itemKey) ||
      (mining.ores as Record<string, OreDef | undefined>)[itemKey];
    if (!def) {
      return { ok: false as const, error: errorContainer("❌ 找不到這種礦石", `key=${itemKey}`, "請從選單重新選擇") };
    }
    const profile = await getOrCreate(client, userId, guildId);
    const have = (profile.backpack || {})[itemKey] || 0;
    if (have <= 0) {
      return {
        ok: false as const,
        error: errorContainer(
          `📭 背包裡沒有 ${def.name}`,
          `目前持有：**0** ${TYPE_UNIT.ore}`,
          "用 /挖礦 取得礦石後再來"
        ),
      };
    }
    if (qtyArg && qtyArg > have) {
      return {
        ok: false as const,
        error: errorContainer(
          `❌ 數量不足`,
          `想賣：**${qtyArg}** ${TYPE_UNIT.ore}\n持有：**${have}** ${TYPE_UNIT.ore} ${def.name}`,
          "不填數量即可賣出全部"
        ),
      };
    }
    const qty = qtyArg ? Math.min(qtyArg, have) : have;
    const market = await orePriceEngine.getDailyPrices(client);
    // 活動礦／魚的定義允許沒有 price（目前 config 都有），走不到的 fallback 給 0
    const price =
      typeof market.prices?.[itemKey] === "number" ? market.prices[itemKey] : def.price ?? 0;
    return {
      ok: true as const,
      def, qty, have, price,
      total: price * qty,
      trend: trendLabel(price, def.price ?? 0),
      emoji: def.emoji || "⛏️",
      unit: TYPE_UNIT.ore,
    };
  }

  if (itemType === "fish") {
    if (!fishing?.enabled) {
      return { ok: false as const, error: errorContainer("🔧 釣魚系統尚未啟動", null, "請稍後再試或聯絡管理員") };
    }
    const def =
      eventEngine.resolveFishDef(itemKey) ||
      (fishing.fish as Record<string, FishDef | undefined>)?.[itemKey];
    if (!def) {
      return { ok: false as const, error: errorContainer("❌ 找不到這種魚", `key=${itemKey}`, "請從選單重新選擇") };
    }
    const profile = await getOrCreate(client, userId, guildId);
    const have = ((profile.fish_bag || {}) as Record<string, number | undefined>)[itemKey] || 0;
    if (have <= 0) {
      return {
        ok: false as const,
        error: errorContainer(
          `📭 魚袋裡沒有 ${def.name}`,
          `目前持有：**0** ${TYPE_UNIT.fish}`,
          "用 /釣魚 取得魚類後再來"
        ),
      };
    }
    if (qtyArg && qtyArg > have) {
      return {
        ok: false as const,
        error: errorContainer(
          `❌ 數量不足`,
          `想賣：**${qtyArg}** ${TYPE_UNIT.fish}\n持有：**${have}** ${TYPE_UNIT.fish} ${def.name}`,
          "不填數量即可賣出全部"
        ),
      };
    }
    const qty = qtyArg ? Math.min(qtyArg, have) : have;
    const market = await orePriceEngine.getDailyFishPrices(client);
    const price =
      typeof market.prices?.[itemKey] === "number" ? market.prices[itemKey] : def.price ?? 0;
    return {
      ok: true as const,
      def, qty, have, price,
      total: price * qty,
      trend: trendLabel(price, def.price ?? 0),
      emoji: def.emoji || "🐟",
      unit: TYPE_UNIT.fish,
    };
  }

  if (itemType === "veggie") {
    if (!farming?.enabled) {
      return { ok: false as const, error: errorContainer("🔧 農場系統尚未啟動", null, "請稍後再試或聯絡管理員") };
    }
    const def = (farming.crops as Record<string, CropDef | undefined>)?.[itemKey];
    if (!def) {
      return { ok: false as const, error: errorContainer("❌ 找不到這種農產品", `key=${itemKey}`, "請從選單重新選擇") };
    }
    const profile = await getOrCreate(client, userId, guildId);
    const have = ((profile.veggie_bag || {}) as Record<string, number | undefined>)[itemKey] || 0;
    if (have <= 0) {
      return {
        ok: false as const,
        error: errorContainer(
          `📭 菜籃裡沒有 ${def.name}`,
          `目前持有：**0** ${TYPE_UNIT.veggie}`,
          "用 /採收 取得蔬菜後再來"
        ),
      };
    }
    if (qtyArg && qtyArg > have) {
      return {
        ok: false as const,
        error: errorContainer(
          `❌ 數量不足`,
          `想賣：**${qtyArg}** ${TYPE_UNIT.veggie}\n持有：**${have}** ${TYPE_UNIT.veggie} ${def.name}`,
          "不填數量即可賣出全部"
        ),
      };
    }
    const qty = qtyArg ? Math.min(qtyArg, have) : have;
    const market = await orePriceEngine.getDailyCropPrices(client);
    const base = orePriceEngine.cropBasePrice(itemKey);
    const price = typeof market.prices?.[itemKey] === "number" ? market.prices[itemKey] : base;
    return {
      ok: true as const,
      def, qty, have, price,
      total: price * qty,
      trend: trendLabel(price, base),
      emoji: def.emoji || "🥕",
      unit: TYPE_UNIT.veggie,
    };
  }

  if (itemType === "item") {
    const s = getSellableItem(itemKey);
    if (!s) {
      return { ok: false as const, error: errorContainer("❌ 這個道具不能賣給系統", `key=${itemKey}`, "請從選單重新選擇可賣的道具") };
    }
    const profile = await getOrCreate(client, userId, guildId);
    const have = profile[s.field] || 0;
    if (have <= 0) {
      return {
        ok: false as const,
        error: errorContainer(
          `📭 背包裡沒有 ${s.name}`,
          `目前持有：**0** ${s.unit}`,
          "到 /商店 購買，或地城探索取得後再來"
        ),
      };
    }
    if (qtyArg && qtyArg > have) {
      return {
        ok: false as const,
        error: errorContainer(
          `❌ 數量不足`,
          `想賣：**${qtyArg}** ${s.unit}\n持有：**${have}** ${s.unit} ${s.name}`,
          "不填數量即可賣出全部"
        ),
      };
    }
    const qty = qtyArg ? Math.min(qtyArg, have) : have;
    return {
      ok: true as const,
      def: { name: s.name, emoji: s.emoji },
      qty, have,
      price: s.sellPrice,
      total: s.sellPrice * qty,
      trend: "",
      emoji: s.emoji,
      unit: s.unit,
      sellField: s.field,
    };
  }

  return { ok: false as const, error: errorContainer("❌ 未知物品類型", `itemType=${itemType}`, "請從選單重新選擇") };
}

function buildConfirmContainer({
  userId,
  itemType,
  itemKey,
  preview,
  qtyArg,
  taper,
}: Omit<SellTarget, "guildId"> & { preview: SellPreview; taper: TaperQuote }) {
  const { def, qty, have, price, trend, emoji, unit } = preview;
  const { total } = taper;
  const qtyToken = qtyArg ? String(qty) : "all";

  const intentLine = qtyArg
    ? `-# 你指定賣出 **${qty}** ${unit}（共持有 ${have} ${unit}）`
    : `-# 未指定數量 → 將賣出**全部 ${qty}** ${unit}`;

  return new ContainerBuilder()
    .setAccentColor(0xf1c40f)
    .addTextDisplayComponents(
      new TextDisplayBuilder().setContent(
        `# 🤔 確認賣給系統？\n` +
        `${emoji} **${def.name}** ×${qty} ＠${price.toLocaleString()}${trend}\n` +
        `→ 預估收益 **${total.toLocaleString()} ${COIN_EMOJI}**（系統收購）` +
        (taper.note ? `\n${taper.note}` : "")
      )
    )
    .addSeparatorComponents(new SeparatorBuilder())
    .addTextDisplayComponents(
      new TextDisplayBuilder().setContent(
        `${intentLine}\n` +
        (itemType === "item"
          ? ""
          : "-# 💡 想賣給玩家更高價？用 `/市集 賣礦` 或 `/市集 賣魚` 上架\n") +
        `-# 點下方紅色按鈕確認，否則本次不會扣物品也不會給錢`
      )
    )
    .addActionRowComponents(
      new ActionRowBuilder<ButtonBuilder>().addComponents(
        new ButtonBuilder()
          .setCustomId(`${SELL_CONFIRM_PREFIX}${userId}_${itemType}_${qtyToken}_${itemKey}`)
          .setLabel(`確認賣給系統 ×${qty}（+${total.toLocaleString()}）`)
          .setStyle(ButtonStyle.Danger),
      )
    )
    .addSeparatorComponents(new SeparatorBuilder())
    .addActionRowComponents(
      new ActionRowBuilder<ButtonBuilder>().addComponents(
        new ButtonBuilder()
          .setCustomId(`${SELL_CANCEL_PREFIX}${userId}`)
          .setLabel("取消")
          .setStyle(ButtonStyle.Secondary)
      )
    );
}

async function executeSell(
  client: Client,
  interaction: CommandEntryInteraction,
  { userId, guildId, itemType, itemKey, qtyArg }: SellTarget,
) {
  const preview = await previewSell(client, { userId, guildId, itemType, itemKey, qtyArg });
  if (!preview.ok) {
    return interaction.editReply({ components: [preview.error], flags: MessageFlags.IsComponentsV2 });
  }

  if (itemType === "ore") {
    return finalizeOreSell(client, interaction, { userId, guildId, itemKey, preview });
  }
  if (itemType === "fish") {
    return finalizeFishSell(client, interaction, { userId, guildId, itemKey, preview });
  }
  if (itemType === "veggie") {
    return finalizeVeggieSell(client, interaction, { userId, guildId, itemKey, preview });
  }
  if (itemType === "item") {
    // itemType 與 preview 的分支一致（都由 previewSell 依同一個 itemType 產生），
    // 但型別上關聯不起來
    return finalizeItemSell(client, interaction, {
      userId,
      guildId,
      itemKey,
      preview: preview as ItemSellPreview,
    });
  }
}

// 從 /背包 的「賣出」按鈕：先跳彈窗輸入數量（帶入目前持有量），送出後才進確認框。
function buildSellQtyModal({
  ownerId,
  itemType,
  itemKey,
  preview,
}: {
  ownerId: string;
  itemType: SellItemType;
  itemKey: string;
  preview: SellPreview;
}) {
  const { def, have, unit } = preview;
  const modal = new ModalBuilder()
    .setCustomId(`${SELL_MODAL_QTY_PREFIX}${ownerId}_${itemType}_${itemKey}`)
    .setTitle(`賣出 ${def.name}`.slice(0, 45));
  const input = new TextInputBuilder()
    .setCustomId("qty")
    .setLabel(`要賣幾${unit}？（目前持有 ${have}）`.slice(0, 45))
    .setStyle(TextInputStyle.Short)
    .setRequired(true)
    .setMinLength(1)
    .setMaxLength(9)
    .setValue(String(have))
    .setPlaceholder(`輸入 1～${have}，或輸入 all 賣全部`);
  modal.addComponents(new ActionRowBuilder<TextInputBuilder>().addComponents(input));
  return modal;
}

// 只有「按鈕 / select / 指令」會開數量彈窗，modal 本身不會再開一個
async function openSellQtyModal(
  client: Client,
  interaction: Exclude<CommandEntryInteraction, ModalSubmitInteraction>,
  { userId, guildId, itemType, itemKey }: Omit<SellTarget, "qtyArg">,
) {
  const preview = await previewSell(client, { userId, guildId, itemType, itemKey, qtyArg: null });
  if (!preview.ok) {
    return interaction.reply({
      components: [preview.error],
      flags: MessageFlags.IsComponentsV2 | MessageFlags.Ephemeral,
    });
  }
  return interaction.showModal(buildSellQtyModal({ ownerId: userId, itemType, itemKey, preview }));
}

// 彈窗送出：解析數量 → previewSell → 顯示確認框（沿用 buildConfirmContainer / SELL_CONFIRM_PREFIX）。
async function handleSellModalSubmit(
  client: Client,
  interaction: ModalSubmitInteraction,
  { userId, guildId, itemType, itemKey }: Omit<SellTarget, "qtyArg">,
) {
  const raw = (interaction.fields.getTextInputValue("qty") || "").trim();
  let qtyArg;
  if (/^(all|全部|max|最大)$/i.test(raw)) {
    qtyArg = null;
  } else {
    const n = Number(raw);
    if (!Number.isInteger(n) || n <= 0) {
      return interaction.reply({
        components: [errorContainer("❌ 數量無效", `你輸入了「${raw}」`, "請輸入正整數，或輸入 all 賣全部")],
        flags: MessageFlags.IsComponentsV2 | MessageFlags.Ephemeral,
      });
    }
    qtyArg = n;
  }

  const preview = await previewSell(client, { userId, guildId, itemType, itemKey, qtyArg });
  if (!preview.ok) {
    return interaction.reply({
      components: [preview.error],
      flags: MessageFlags.IsComponentsV2 | MessageFlags.Ephemeral,
    });
  }

  const taper = await quoteSellTaper(client, userId, guildId, `${itemType}_${itemKey}`, preview.total);
  const container = buildConfirmContainer({ userId, itemType, itemKey, preview, qtyArg, taper });
  return interaction.reply({
    components: [container],
    flags: MessageFlags.IsComponentsV2 | MessageFlags.Ephemeral,
  });
}

async function finalizeItemSell(
  client: Client,
  interaction: CommandEntryInteraction,
  {
    userId,
    guildId,
    itemKey,
    preview,
  }: Omit<SellTarget, "itemType" | "qtyArg"> & { preview: ItemSellPreview },
) {
  const { def, qty, price, emoji, unit, sellField } = preview;
  const { total, note: taperNote } = await applySellTaper(client, userId, guildId, `item_${itemKey}`, preview.total);

  await client.miningProfilesCollection.updateOne(
    { userId, guildId },
    {
      // sellField 是 config 決定的欄位名（backpack.* / fish_bag.* …），動態 key
      $inc: { [sellField]: -qty } as UpdateFilter<MiningProfileDoc>["$inc"],
      $set: { updatedAt: new Date() },
    }
  );

  const grant = await grantCoins(client, {
    userId, guildId,
    username: interaction.user.username,
    amount: total,
    source: "item_sell",
    member: interaction.member,
    meta: { item: itemKey, qty },
  });

  const container = new ContainerBuilder()
    .setAccentColor(0x2ecc71)
    .addTextDisplayComponents(
      new TextDisplayBuilder().setContent(
        `# ${COIN_EMOJI} 賣出成功\n` +
        `${emoji} **${def.name}** ×${qty}${unit} ＠${price.toLocaleString()}\n` +
        `→ **+${total.toLocaleString()} ${COIN_EMOJI}**`
      )
    )
    .addSeparatorComponents(new SeparatorBuilder())
    .addTextDisplayComponents(
      new TextDisplayBuilder().setContent(
        `**目前餘額**　${(grant?.doc?.totalCoins ?? 0).toLocaleString()} ${COIN_EMOJI}\n` +
        `-# 系統固定收購價・到 /商店 可再買回` +
        (taperNote ? `\n${taperNote}` : "")
      )
    );

  await interaction.editReply({ components: [container], flags: MessageFlags.IsComponentsV2 });
}

async function finalizeOreSell(
  client: Client,
  interaction: CommandEntryInteraction,
  {
    userId,
    guildId,
    itemKey,
    preview,
  }: Omit<SellTarget, "itemType" | "qtyArg"> & { preview: SellPreview },
) {
  const { def, qty, price, trend } = preview;
  const { total, note: taperNote } = await applySellTaper(client, userId, guildId, `ore_${itemKey}`, preview.total);

  await client.miningProfilesCollection.updateOne(
    { userId, guildId },
    { $inc: { [`backpack.${itemKey}`]: -qty }, $set: { updatedAt: new Date() } }
  );

  const grant = await grantCoins(client, {
    userId, guildId,
    username: interaction.user.username,
    amount: total,
    source: "mining_sell",
    member: interaction.member,
    meta: { ores: [{ ore: itemKey, qty }] },
  });

  const granted = grant?.granted ?? total;
  const bonusLine = granted > total
    ? `\n-# 含倍率加成（基礎 ${total.toLocaleString()} → 實得 ${granted.toLocaleString()}）`
    : "";

  const container = new ContainerBuilder()
    .setAccentColor(0x2ecc71)
    .addTextDisplayComponents(
      new TextDisplayBuilder().setContent(
        `# ${COIN_EMOJI} 賣出成功\n` +
        `${def.emoji || "⛏️"} **${def.name}** ×${qty} ＠${price.toLocaleString()}${trend}\n` +
        `→ **+${granted.toLocaleString()} ${COIN_EMOJI}**${bonusLine}`
      )
    )
    .addSeparatorComponents(new SeparatorBuilder())
    .addTextDisplayComponents(
      new TextDisplayBuilder().setContent(
        `**目前餘額**　${(grant?.doc?.totalCoins ?? 0).toLocaleString()} ${COIN_EMOJI}\n` +
        `-# 依今日行情計價・用 /行情 查看當日收購價` +
        (taperNote ? `\n${taperNote}` : "")
      )
    );

  await interaction.editReply({ components: [container], flags: MessageFlags.IsComponentsV2 });

  await applyQuestHooks(
    client,
    { interaction, user: interaction.user, userId, guildId, member: interaction.member, username: interaction.user.username },
    [
      { questId: "daily_sell_ore" },
      { questId: "weekly_sell_value", type: "meta", key: "sellValue", delta: total },
    ]
  );
}

async function finalizeFishSell(
  client: Client,
  interaction: CommandEntryInteraction,
  {
    userId,
    guildId,
    itemKey,
    preview,
  }: Omit<SellTarget, "itemType" | "qtyArg"> & { preview: SellPreview },
) {
  const { def, qty, price, trend } = preview;
  const { total, note: taperNote } = await applySellTaper(client, userId, guildId, `fish_${itemKey}`, preview.total);

  await client.miningProfilesCollection.updateOne(
    { userId, guildId },
    { $inc: { [`fish_bag.${itemKey}`]: -qty }, $set: { updatedAt: new Date() } }
  );

  const grant = await grantCoins(client, {
    userId, guildId,
    username: interaction.user.username,
    amount: total,
    source: "fish_sell",
    member: interaction.member,
    meta: { fish: itemKey, qty },
  });

  const granted = grant?.granted ?? total;
  const bonusLine = granted > total
    ? `\n-# 含倍率加成（基礎 ${total.toLocaleString()} → 實得 ${granted.toLocaleString()}）`
    : "";

  const container = new ContainerBuilder()
    .setAccentColor(0x2ecc71)
    .addTextDisplayComponents(
      new TextDisplayBuilder().setContent(
        `# ${COIN_EMOJI} 賣出成功\n` +
        `${def.emoji} **${def.name}** ×${qty} ＠${price.toLocaleString()}${trend}\n` +
        `→ **+${granted.toLocaleString()} ${COIN_EMOJI}**${bonusLine}`
      )
    )
    .addSeparatorComponents(new SeparatorBuilder())
    .addTextDisplayComponents(
      new TextDisplayBuilder().setContent(
        `**目前餘額**　${(grant?.doc?.totalCoins ?? 0).toLocaleString()} ${COIN_EMOJI}\n` +
        `-# 依今日行情計價・魚價每日波動` +
        (taperNote ? `\n${taperNote}` : "")
      )
    );

  await interaction.editReply({ components: [container], flags: MessageFlags.IsComponentsV2 });
}

async function finalizeVeggieSell(
  client: Client,
  interaction: CommandEntryInteraction,
  {
    userId,
    guildId,
    itemKey,
    preview,
  }: Omit<SellTarget, "itemType" | "qtyArg"> & { preview: SellPreview },
) {
  const { def, qty, price, trend } = preview;
  const { total, note: taperNote } = await applySellTaper(client, userId, guildId, `veggie_${itemKey}`, preview.total);

  await client.miningProfilesCollection.updateOne(
    { userId, guildId },
    { $inc: { [`veggie_bag.${itemKey}`]: -qty }, $set: { updatedAt: new Date() } },
  );

  const grant = await grantCoins(client, {
    userId, guildId,
    username: interaction.user.username,
    amount: total,
    source: "farm_sell",
    member: interaction.member,
    meta: { veggie: itemKey, qty },
  });

  const container = new ContainerBuilder()
    .setAccentColor(0x2ecc71)
    .addTextDisplayComponents(
      new TextDisplayBuilder().setContent(
        `# ${COIN_EMOJI} 賣出成功\n` +
        `${def.emoji} **${def.name}** ×${qty} ＠${price.toLocaleString()}${trend}\n` +
        `→ **+${total.toLocaleString()} ${COIN_EMOJI}**`
      )
    )
    .addSeparatorComponents(new SeparatorBuilder())
    .addTextDisplayComponents(
      new TextDisplayBuilder().setContent(
        `**目前餘額**　${(grant?.doc?.totalCoins ?? 0).toLocaleString()} ${COIN_EMOJI}\n` +
        `-# 依今日行情計價・用 /行情 查看當日收購價` +
        (taperNote ? `\n${taperNote}` : "")
      )
    );

  await interaction.editReply({ components: [container], flags: MessageFlags.IsComponentsV2 });
}

const command: BibiCommand = {
  channelBuckets: ["mining", "fishing", "marketplace", "farm"],
  data: new SlashCommandBuilder()
    .setName("賣出")
    .setDescription("把礦石、魚、農產品或道具賣給系統換金幣，依當日行情計價 🪙")
    .setContexts(InteractionContextType.Guild)
    .addStringOption((o) =>
      o
        .setName("物品")
        .setDescription("要賣的礦石或魚種")
        .setRequired(true)
        .addChoices(...sellChoices())
    )
    .addIntegerOption((o) =>
      o
        .setName("數量")
        .setDescription("要賣的數量（不填則賣出全部）")
        .setRequired(false)
        .setMinValue(1)
    ),


  run: async (client, interaction) => {
    await interaction.deferReply();

    try {
      if (!client.miningProfilesCollection) {
        return interaction.editReply({
          components: [errorContainer("🔧 系統尚未啟動", null, "請稍後再試或聯絡管理員")],
          flags: MessageFlags.IsComponentsV2,
        });
      }

      const userId = interaction.user.id;
      const guildId = interaction.guildId as string;
      const itemArg = interaction.options.getString("物品", true);
      const qtyArg = interaction.options.getInteger("數量");

      // 選單的 value 固定是 `<itemType>:<itemKey>`，previewSell 自己會擋掉未知類別
      const [itemType, itemKey] = itemArg.split(":") as [SellItemType, string];

      const preview = await previewSell(client, { userId, guildId, itemType, itemKey, qtyArg });
      if (!preview.ok) {
        return interaction.editReply({ components: [preview.error], flags: MessageFlags.IsComponentsV2 });
      }

      const taper = await quoteSellTaper(client, userId, guildId, `${itemType}_${itemKey}`, preview.total);
      const container = buildConfirmContainer({ userId, itemType, itemKey, preview, qtyArg, taper });
      await interaction.editReply({ components: [container], flags: MessageFlags.IsComponentsV2 });
    } catch (error) {
      logger.error(`/賣出:\n${error}\n${errStack(error)}`);
      await interaction.editReply("🔧 賣出失敗，請呼叫舒舒！").catch(() => {});
    }
  },
};

export = Object.assign(command, {
  SELL_CONFIRM_PREFIX,
  SELL_CANCEL_PREFIX,
  SELL_MODAL_OPEN_PREFIX,
  SELL_MODAL_QTY_PREFIX,
  executeSell,
  openSellQtyModal,
  handleSellModalSubmit,
});
