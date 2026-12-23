import { displayNameOf } from "../../utils/memberRoles";
import {
  ActionRowBuilder,
  ButtonBuilder,
  ButtonStyle,
  ModalBuilder,
  TextInputBuilder,
  TextInputStyle,
  MessageFlags
} from "discord.js";
import { ObjectId } from "mongodb";

import equipItem = require("../../features/shop/equipItem");
import buyItem = require("../../features/shop/buyItem");
import { getItem, isStackable } from "../../features/shop/catalog";
import { getStackInfo } from "../../features/shop/stackInfo";
import * as backpackExpansion from "../../features/shop/backpackExpansion";
import { buildBlockedView } from "../../features/shop/backpackExpansionView";
import { getOrCreate as getMiningProfile } from "../../features/mining/miningProfile";
import {
  buildBackpackView,
  UNIFIED_EQUIP_ID
} from "../../features/shop/backpackView";
import { buildShopView } from "../../features/shop/shopView";
import {
  buildBuyConfirmView,
  CONFIRM_PREFIX,
  CANCEL_ID
} from "../../features/shop/buyConfirmView";
import { MONEY_EMOJI } from "../../constants/coin";
import { consume } from "../../utils/rateLimiter";
import { deferReplySafe, deferUpdateSafe } from "../../utils/safeAck";
import {
  MAX_LEN,
  CARDNO_OPEN_ID,
  CARDNO_MODAL_ID,
  groupBy4,
  ownsDonorCard,
  setCustomCardNumber
} from "../../features/donation/customCardNumber";
import { errStack } from "../../utils/errorInfo";
import type { ButtonInteraction, Client, ModalSubmitInteraction, StringSelectMenuInteraction } from "discord.js";


import { fetchGuildMember } from "../../utils/memberRoles";
import type { LooseResult } from "../../types/serviceResult";
import type { ShopItem } from "../../features/shop/catalog";
import logger = require("../../utils/logger");
type BuyResult = LooseResult<Awaited<ReturnType<typeof buyItem>>>;
type BuySuccess = Extract<Awaited<ReturnType<typeof buyItem>>, { ok: true }>;

// 這支 handler 同時吃多種互動；isBtn / isSelect 之類的旗標在函式開頭就算好，
// TS 沒辦法在使用處跟著窄化，所以 values / fields / showModal 維持 as 轉型。
const EQUIP_BTN_PREFIX = "shop_equip_btn_";
const TITLE_OPEN_PREFIX = "shop_title_open_";
const TITLE_MODAL_PREFIX = "shop_title_modal_";
const EQUIP_SELECT_PREFIX = "shop_equip_select_";
const TITLE_SELECT_ID = "shop_title_select";
const CAT_SELECT_ID = "shop_cat";
const NAV_PREFIX = "shop_nav_";
const BUY_PREFIX = "shop_buy_";
const QTY_BUY_MODAL_PREFIX = "shop_qtybuy_";
const CUSTOM_COLOR_MODAL_ID = "shop_custom_color_modal";

function isValidObjectId(id: string) {
  if (typeof id !== "string") return false;
  try {
    return new ObjectId(id).toString() === id;
  } catch (_) {
    return false;
  }
}

function buildTitleModal(inventoryId: string) {
  const modal = new ModalBuilder()
    .setCustomId(`${TITLE_MODAL_PREFIX}${inventoryId}`)
    .setTitle("設定自訂稱號");
  const input = new TextInputBuilder()
    .setCustomId("title_text")
    .setLabel("稱號文字（最多 24 字）")
    .setStyle(TextInputStyle.Short)
    .setRequired(true)
    .setMinLength(1)
    .setMaxLength(24);
  modal.addComponents(new ActionRowBuilder<TextInputBuilder>().addComponents(input));
  return modal;
}

// 可堆疊商品的「輸入購買數量」Modal。label 帶限購／持有資訊，placeholder 給可輸入範圍。
function buildQtyModal(item: ShopItem, info: Awaited<ReturnType<typeof getStackInfo>>) {
  const { max, maxStack, dailyLimit, owned, boughtToday, unit, maxBuyNow } = info;
  const labelParts = ["數量"];
  if (info.capacity != null) {
    // 背包擴充：價格隨容量遞增，label 直接標出目前容量與下一筆實價。
    labelParts.push(`容量 ${info.capacity}/${info.capacityMax}`);
    if (info.nextPrice != null) labelParts.push(`下一筆 ${info.nextPrice.toLocaleString()}`);
  } else if (owned != null) {
    labelParts.push(maxStack != null ? `持有 ${owned}/${maxStack}` : `持有 ${owned}${unit}`);
  }
  if (dailyLimit != null) labelParts.push(`今日 ${boughtToday}/${dailyLimit}`);
  let label = labelParts.join("｜");
  if (label.length > 45) label = label.slice(0, 45);

  const upper = maxBuyNow > 0 ? maxBuyNow : max;
  const modal = new ModalBuilder()
    .setCustomId(`${QTY_BUY_MODAL_PREFIX}${item.id}`)
    .setTitle(`購買 ${item.name}`.slice(0, 45));
  const input = new TextInputBuilder()
    .setCustomId("qty")
    .setLabel(label)
    .setStyle(TextInputStyle.Short)
    .setRequired(true)
    .setMinLength(1)
    .setMaxLength(4)
    .setPlaceholder(`輸入 1～${upper}，本次最多 ${upper} ${unit}`);
  modal.addComponents(new ActionRowBuilder<TextInputBuilder>().addComponents(input));
  return modal;
}

function buildCustomColorModal(item: ShopItem) {
  const modal = new ModalBuilder()
    .setCustomId(CUSTOM_COLOR_MODAL_ID)
    .setTitle(`自訂顏色（${item.price.toLocaleString()} 金幣・30 天）`);
  const input = new TextInputBuilder()
    .setCustomId("hex_color")
    .setLabel("HEX 色碼（送出即確認購買）")
    .setStyle(TextInputStyle.Short)
    .setRequired(true)
    .setMinLength(4)
    .setMaxLength(7)
    .setPlaceholder("#RRGGBB，例：#FF5733");
  modal.addComponents(new ActionRowBuilder<TextInputBuilder>().addComponents(input));
  return modal;
}

function buildCardNumberModal() {
  const modal = new ModalBuilder()
    .setCustomId(CARDNO_MODAL_ID)
    .setTitle("設定贊助卡號");
  const input = new TextInputBuilder()
    .setCustomId("cardno_text")
    .setLabel(`卡號（英文/數字/空白，最多 ${MAX_LEN} 字）`)
    .setPlaceholder("留空並送出＝清除自訂卡號")
    .setStyle(TextInputStyle.Short)
    .setRequired(false)
    .setMaxLength(MAX_LEN);
  modal.addComponents(new ActionRowBuilder<TextInputBuilder>().addComponents(input));
  return modal;
}

async function handleCardNumberModalSubmit(client: Client, interaction: ButtonInteraction | ModalSubmitInteraction | StringSelectMenuInteraction) {
  if (!(await deferReplySafe(interaction, { flags: MessageFlags.Ephemeral }))) return;
  const raw = (interaction as ModalSubmitInteraction).fields.getTextInputValue("cardno_text");
  const result = await setCustomCardNumber(client, {
    userId: interaction.user.id,
    guildId: interaction.guildId as string,
    raw,
  });
  if (!result.ok) {
    return interaction.editReply(
      result.error === "locked"
        ? "🔒 自訂卡號是「贊助限定卡面」專屬功能。"
        : `❌ 卡號格式不符：${result.error}。`
    );
  }
  if (result.cleared) {
    return interaction.editReply("✅ 已清除自訂卡號，卡面將顯示系統預設編號。");
  }
  return interaction.editReply(`✅ 卡號已設定為：\`${groupBy4(result.value)}\``);
}

// 切換分類 → 回到該分類第 1 頁（直接更新公開面板）
async function handleCategorySelect(client: Client, interaction: ButtonInteraction | ModalSubmitInteraction | StringSelectMenuInteraction) {
  if (!(await deferUpdateSafe(interaction))) return;
  const catIndex = parseInt((interaction as StringSelectMenuInteraction).values?.[0], 10) || 0;
  const view = await buildShopView(catIndex, 0, {
    client,
    userId: interaction.user.id,
    guildId: interaction.guildId as string,
  });
  await interaction.editReply(view);
}

// 分頁：customId = shop_nav_<catIndex>_<page>_<action>
async function handleNav(client: Client, interaction: ButtonInteraction | ModalSubmitInteraction | StringSelectMenuInteraction) {
  const parts = interaction.customId.split("_"); // shop nav cat page action
  const catIndex = parseInt(parts[2], 10) || 0;
  const page = parseInt(parts[3], 10) || 0;
  const action = parts[4];

  if (!(await deferUpdateSafe(interaction))) return;

  let target = page;
  if (action === "first") target = 0;
  else if (action === "prev") target = page - 1;
  else if (action === "refresh") target = page;
  else if (action === "next") target = page + 1;
  else if (action === "last") target = Number.MAX_SAFE_INTEGER; // buildShopView 會夾到最後一頁

  const view = await buildShopView(catIndex, target, {
    client,
    userId: interaction.user.id,
    guildId: interaction.guildId as string,
  });
  await interaction.editReply(view);
}

// 購買鈕：customId = shop_buy_<itemId>。
// - 可堆疊商品：彈出 Modal 讓玩家直接輸入數量（label 顯示限購／持有資訊）。
// - role_color_custom：彈出 Modal 輸入 HEX 色碼。
// - 其餘（一次買 1 筆）：跳出僅自己可見的確認面板防誤觸。
async function handleBuyButton(client: Client, interaction: ButtonInteraction | ModalSubmitInteraction | StringSelectMenuInteraction, itemId: string) {
  const item = getItem(itemId);
  if (!item) {
    return interaction.reply({ content: "❌ 找不到該商品", flags: MessageFlags.Ephemeral });
  }
  if (item.type === "role_color_custom") {
    return (interaction as ButtonInteraction).showModal(buildCustomColorModal(item));
  }
  if (isStackable(item)) {
    const info = await getStackInfo(client, {
      userId: interaction.user.id,
      guildId: interaction.guildId as string,
      item,
    });
    if (info.maxBuyNow <= 0) {
      // 背包擴充擋下時要說清楚是撞上限還是門檻未達成（與扣款路徑共用同一支判斷）。
      if (item.type === "mining_backpack") {
        const profile = await getMiningProfile(client, interaction.user.id, interaction.guildId as string);
        const blocked = await backpackExpansion.describeBlock(client, {
          userId: interaction.user.id,
          guildId: interaction.guildId as string,
          profile,
          item,
          chunks: 1,
        });
        if (blocked) return interaction.reply(buildBlockedView(blocked));
      }
      const reason =
        info.dailyLimit != null && info.boughtToday >= info.dailyLimit
          ? `今日已達購買上限（${info.boughtToday}/${info.dailyLimit}）`
          : `已達持有上限（${info.owned}/${info.maxStack}）`;
      return interaction.reply({
        content: `🚫 「${item.name}」${reason}，暫時無法再購買。`,
        flags: MessageFlags.Ephemeral,
      });
    }
    return (interaction as ButtonInteraction).showModal(buildQtyModal(item, info));
  }
  const view = buildBuyConfirmView(item, 1);
  await interaction.reply({ ...view, flags: MessageFlags.Ephemeral });
}

// 自訂顏色 Modal 送出：驗證 HEX → 扣款 → 存入背包 → 提供裝備按鈕
async function handleCustomColorModalSubmit(client: Client, interaction: ButtonInteraction | ModalSubmitInteraction | StringSelectMenuInteraction) {
  const rl = consume(interaction.user.id, "shop:buy", { windowMs: 2500, max: 1 });
  if (!rl.allowed) {
    return interaction.reply({
      content: `⏳ 別急，${Math.ceil(rl.retryAfterMs / 1000)} 秒後再試。`,
      flags: MessageFlags.Ephemeral,
    });
  }

  const hexRaw = (interaction as ModalSubmitInteraction).fields.getTextInputValue("hex_color").trim();
  const match = /^#?([0-9A-Fa-f]{3}|[0-9A-Fa-f]{6})$/.exec(hexRaw);
  if (!match) {
    return interaction.reply({
      content: "❌ 無效的 Hex 色碼，請使用 `#RRGGBB` 格式（例：`#FF5733`）",
      flags: MessageFlags.Ephemeral,
    });
  }

  let hexDigits = match[1].toUpperCase();
  if (hexDigits.length === 3) {
    hexDigits = hexDigits[0]+hexDigits[0]+hexDigits[1]+hexDigits[1]+hexDigits[2]+hexDigits[2];
  }
  const hex = `#${hexDigits}`;

  if (!(await deferReplySafe(interaction, { flags: MessageFlags.Ephemeral }))) return;

  const item = getItem("color_custom");
  if (!item) return interaction.editReply({ content: "❌ 找不到商品設定" });

  const result = await buyItem(client, {
    userId: interaction.user.id,
    guildId: interaction.guildId as string,
    username: interaction.user.username,
    member: interaction.member,
    itemId: "color_custom",
    quantity: 1,
    overridePayload: { hex, roleName: `🎨 ${hex}` },
  });

  if (!result.ok) return interaction.editReply({ content: `❌ ${result.error}`, components: [] });

  const lines = [
    `✅ 已購買 **自訂顏色** — \`${hex}\``,
    `・花費：${(result.totalPrice || item.price).toLocaleString()} ${MONEY_EMOJI}`,
    `・剩餘餘額：${(result.balanceAfter || 0).toLocaleString()} ${MONEY_EMOJI}`,
  ];
  if (result.expiresAt) {
    const ts = Math.floor(new Date(result.expiresAt).getTime() / 1000);
    lines.push(`・有效期限：<t:${ts}:f>（<t:${ts}:R>）`);
  }

  // inventoryDoc 有兩種形狀：insertOne 的結果（有 insertedId，可裝備的那幾類）
  // 或 findOneAndUpdate 回的文件（賭場代幣，只是累加數量，沒有裝備按鈕）。
  const invId =
    result.inventoryDoc && "insertedId" in result.inventoryDoc && result.inventoryDoc.insertedId
      ? String(result.inventoryDoc.insertedId)
      : null;
  const components: ActionRowBuilder<ButtonBuilder>[] = [];
  if (invId) {
    components.push(
      new ActionRowBuilder<ButtonBuilder>().addComponents(
        new ButtonBuilder()
          .setCustomId(`${EQUIP_BTN_PREFIX}${invId}`)
          .setLabel("🎨 立即裝備顏色")
          .setStyle(ButtonStyle.Primary)
      )
    );
  }

  await interaction.editReply({ content: lines.join("\n"), components });
}

// 購買成功的回覆內容（確認鈕與數量 Modal 共用）。
function renderPurchaseResult(item: ShopItem, result: BuySuccess) {
  const boughtQty = result.quantity || 1;
  const lines = [
    `✅ 已購買 **${item.name}**${boughtQty > 1 ? ` ×${boughtQty}` : ""}`,
    `・花費：${(result.totalPrice || item.price).toLocaleString()} ${MONEY_EMOJI}`,
    `・剩餘餘額：${(result.balanceAfter || 0).toLocaleString()} ${MONEY_EMOJI}`,
  ];
  if (result.expiresAt) {
    const ts = Math.floor(new Date(result.expiresAt).getTime() / 1000);
    lines.push(`・有效期限：<t:${ts}:f>（<t:${ts}:R>）`);
  }
  if (result.backpack) {
    const b = result.backpack;
    lines.push(
      `・三袋容量：${b.capacityBefore.toLocaleString()} → **${b.capacityAfter.toLocaleString()}** 格（上限 ${backpackExpansion.maxSlots().toLocaleString()}）`,
    );
    if (b.nextPrice != null) {
      lines.push(`・下一筆擴充：${b.nextPrice.toLocaleString()} ${MONEY_EMOJI}`);
    }
  }
  if (item.type === "xp_boost" || item.type === "coin_boost") {
    lines.push("・效果：已自動套用（可一次買多瓶；時效內重買會累積時間）");
    lines.push("・多個藥水同時生效時，倍率取最高；目前倍率可用 `/加成` 查看");
  }
  if (item.type?.startsWith("mining_stamina_potion")) {
    lines.push("・已加入背包，到 `/背包` 點「使用」即可恢復體力");
  }

  // casino_token 是 upsert 後的文件（沒有 insertedId），一次性商品才是 insertOne 的結果
  const inserted =
    result.inventoryDoc && "insertedId" in result.inventoryDoc
      ? result.inventoryDoc.insertedId
      : null;
  const invId = inserted ? String(inserted) : null;
  const components: ActionRowBuilder<ButtonBuilder>[] = [];
  if (
    invId &&
    (item.type === "role_color" ||
      item.type === "wallet_theme" ||
      item.type === "card_accent")
  ) {
    const label =
      item.type === "role_color"
        ? "🎨 立即裝備顏色"
        : item.type === "wallet_theme"
          ? "🎴 立即套用卡面"
          : "🌈 立即套用顏色";
    components.push(
      new ActionRowBuilder<ButtonBuilder>().addComponents(
        new ButtonBuilder()
          .setCustomId(`${EQUIP_BTN_PREFIX}${invId}`)
          .setLabel(label)
          .setStyle(ButtonStyle.Primary)
      )
    );
  } else if (invId && item.type === "custom_title") {
    components.push(
      new ActionRowBuilder<ButtonBuilder>().addComponents(
        new ButtonBuilder()
          .setCustomId(`${TITLE_OPEN_PREFIX}${invId}`)
          .setLabel("🪪 設定稱號文字")
          .setStyle(ButtonStyle.Primary)
      )
    );
  }

  return { content: lines.join("\n"), components };
}

// 數量 Modal 送出：customId = shop_qtybuy_<itemId>。解析輸入數量 → 扣款。
async function handleQtyBuyModalSubmit(client: Client, interaction: ButtonInteraction | ModalSubmitInteraction | StringSelectMenuInteraction, itemId: string) {
  const item = getItem(itemId);
  if (!item) {
    return interaction.reply({ content: "❌ 找不到該商品", flags: MessageFlags.Ephemeral });
  }
  const raw = ((interaction as ModalSubmitInteraction).fields.getTextInputValue("qty") || "").trim();
  const qty = Math.floor(Number(raw));
  if (!Number.isFinite(qty) || qty < 1) {
    return interaction.reply({
      content: "❌ 請輸入大於 0 的整數數量。",
      flags: MessageFlags.Ephemeral,
    });
  }

  if (!(await deferReplySafe(interaction, { flags: MessageFlags.Ephemeral }))) return;
  const result = await buyItem(client, {
    userId: interaction.user.id,
    guildId: interaction.guildId as string,
    username: interaction.user.username,
    member: interaction.member,
    itemId,
    quantity: qty,
  });
  if (!result.ok) {
    if (result.errorKind) {
      return interaction.editReply(buildBlockedView(result, { ephemeral: false }));
    }
    return interaction.editReply({ content: `❌ ${result.error}`, components: [] });
  }
  await interaction.editReply(renderPurchaseResult(item, result));
}

// 確認購買：customId = shop_confirm_<qty>_<itemId>。真正扣款發生在這裡。
async function handleConfirmButton(client: Client, interaction: ButtonInteraction, qty: number, itemId: string) {
  const item = getItem(itemId);
  if (!item) {
    return interaction.update({ content: "❌ 找不到該商品", components: [] });
  }

  // 真正的購買：先把確認面板鎖住（移除按鈕）再扣款，避免重複送出
  await interaction.update({ content: "⏳ 購買處理中…", components: [] });

  const result = await buyItem(client, {
    userId: interaction.user.id,
    guildId: interaction.guildId as string,
    username: interaction.user.username,
    member: interaction.member,
    itemId,
    quantity: qty,
  });

  if (!result.ok) {
    if (result.errorKind) {
      return interaction.editReply(buildBlockedView(result, { ephemeral: false }));
    }
    return interaction.editReply({ content: `❌ ${result.error}`, components: [] });
  }

  await interaction.editReply(renderPurchaseResult(item, result));
}

// 換色 / 稱號會真的去加減身分組，需要真的 GuildMember；快取沒命中時 interaction.member
// 是 APIInteractionGuildMember（roles 只是 string[]），補抓一次。
async function memberFor(
  interaction: ButtonInteraction | StringSelectMenuInteraction | ModalSubmitInteraction,
) {
  if (!interaction.guild) return null;
  return fetchGuildMember(interaction.guild, interaction.member, interaction.user.id);
}

// 取消購買：把確認面板收掉。
async function handleCancelButton(client: Client, interaction: ButtonInteraction) {
  await interaction.update({ content: "🛒 已取消購買。", components: [] });
}

async function handleEquipButton(client: Client, interaction: ButtonInteraction, inventoryId: string) {
  if (!(await deferReplySafe(interaction, { flags: MessageFlags.Ephemeral }))) return;
  const result = await equipItem(client, {
    userId: interaction.user.id,
    guildId: interaction.guildId as string,
    member: await memberFor(interaction),
    guild: interaction.guild,
    inventoryId,
  });
  if (!result.ok) return interaction.editReply(`❌ ${result.error}`);
  await interaction.editReply(`✅ 已裝備 **${result.item.name}**`);
}

async function handleEquipFromInventorySelect(
  client: Client,
  interaction: ButtonInteraction | StringSelectMenuInteraction,
  inventoryId: string,
) {
  if (!(await deferUpdateSafe(interaction))) return;
  const result = await equipItem(client, {
    userId: interaction.user.id,
    guildId: interaction.guildId as string,
    member: await memberFor(interaction),
    guild: interaction.guild,
    inventoryId,
  });

  if (!result.ok) {
    return interaction.followUp({
      content: `❌ ${result.error}`,
      flags: MessageFlags.Ephemeral,
    });
  }

  try {
    const view = await buildBackpackView(client, {
      userId: interaction.user.id,
      guildId: interaction.guildId as string,
      displayName:
        displayNameOf(
        interaction.member,
        interaction.user.displayName || interaction.user.username,
      ),
    });
    await interaction.editReply(view);
  } catch (err) {
    logger.error(`refresh backpack view: ${err}`);
  }

  await interaction
    .followUp({
      content: `✅ 已裝備 **${result.item.name}**`,
      flags: MessageFlags.Ephemeral,
    })
    .catch(() => {});
}

async function handleTitleModalSubmit(client: Client, interaction: ModalSubmitInteraction, inventoryId: string) {
  if (!(await deferReplySafe(interaction, { flags: MessageFlags.Ephemeral }))) return;
  const text = interaction.fields.getTextInputValue("title_text");
  if (!text || !text.trim()) {
    return interaction.editReply("❌ 稱號不可為空");
  }
  const result = await equipItem(client, {
    userId: interaction.user.id,
    guildId: interaction.guildId as string,
    member: await memberFor(interaction),
    guild: interaction.guild,
    inventoryId,
    titleText: text,
  });
  if (!result.ok) return interaction.editReply(`❌ ${result.error}`);
  await interaction.editReply(
    `✅ 已將稱號設為「${text.trim().slice(0, 24)}」`,
  );
}

async function replyInvalidId(interaction: ButtonInteraction | ModalSubmitInteraction | StringSelectMenuInteraction) {
  try {
    if (interaction.deferred || interaction.replied) return;
    await interaction.reply({
      content: "❌ 道具識別碼無效",
      flags: MessageFlags.Ephemeral,
    });
  } catch (_) {
    /* noop */
  }
}

async function handleShopInteraction(client: Client, interaction: ButtonInteraction | ModalSubmitInteraction | StringSelectMenuInteraction) {
  try {
    if (!client.userInventoryCollection) return;

    const cid = interaction.customId || "";
    const isShopInteraction =
      cid === CAT_SELECT_ID ||
      cid.startsWith(NAV_PREFIX) ||
      cid.startsWith(BUY_PREFIX) ||
      cid.startsWith(QTY_BUY_MODAL_PREFIX) ||
      cid.startsWith(CONFIRM_PREFIX) ||
      cid === CANCEL_ID ||
      cid.startsWith(EQUIP_BTN_PREFIX) ||
      cid.startsWith(TITLE_OPEN_PREFIX) ||
      cid.startsWith(EQUIP_SELECT_PREFIX) ||
      cid === UNIFIED_EQUIP_ID ||
      cid === TITLE_SELECT_ID ||
      cid.startsWith(TITLE_MODAL_PREFIX) ||
      cid === CARDNO_OPEN_ID ||
      cid === CARDNO_MODAL_ID ||
      cid === CUSTOM_COLOR_MODAL_ID;
    if (!isShopInteraction) return;

    // 防連點：面板瀏覽 / 開啟購買確認限流（購買後的裝備、設定稱號等下游動作不限流）
    const isBrowseOrBuy =
      cid === CAT_SELECT_ID || cid.startsWith(NAV_PREFIX) || cid.startsWith(BUY_PREFIX);
    if (isBrowseOrBuy) {
      const rl = consume(interaction.user.id, "shop:browse", { windowMs: 1000, max: 1 });
      if (!rl.allowed) {
        try {
          await interaction.reply({
            content: `⏳ 點太快了，等 ${Math.ceil(rl.retryAfterMs / 1000)} 秒。`,
            flags: MessageFlags.Ephemeral,
          });
        } catch (_) {
          /* noop */
        }
        return;
      }
    }

    // 防重複扣款：確認購買 / 數量 Modal 送出做較嚴格的限流
    if (
      (interaction.isButton() && cid.startsWith(CONFIRM_PREFIX)) ||
      (interaction.isModalSubmit() && cid.startsWith(QTY_BUY_MODAL_PREFIX))
    ) {
      const rl = consume(interaction.user.id, "shop:buy", { windowMs: 2500, max: 1 });
      if (!rl.allowed) {
        try {
          await interaction.reply({
            content: `⏳ 別急，${Math.ceil(rl.retryAfterMs / 1000)} 秒後再試。`,
            flags: MessageFlags.Ephemeral,
          });
        } catch (_) {
          /* noop */
        }
        return;
      }
    }

    // 商店瀏覽：切換分類 / 分頁
    if (interaction.isStringSelectMenu() && cid === CAT_SELECT_ID) {
      return handleCategorySelect(client, interaction);
    }
    if (interaction.isButton() && cid.startsWith(NAV_PREFIX)) {
      return handleNav(client, interaction);
    }

    // 購買流程：可堆疊商品開數量 Modal；其餘開確認面板 → 確認 / 取消
    if (interaction.isButton() && cid.startsWith(BUY_PREFIX)) {
      return handleBuyButton(client, interaction, cid.slice(BUY_PREFIX.length));
    }
    if (interaction.isModalSubmit() && cid.startsWith(QTY_BUY_MODAL_PREFIX)) {
      return handleQtyBuyModalSubmit(client, interaction, cid.slice(QTY_BUY_MODAL_PREFIX.length));
    }
    if (interaction.isButton() && cid.startsWith(CONFIRM_PREFIX)) {
      const rest = cid.slice(CONFIRM_PREFIX.length); // <qty>_<itemId>
      const us = rest.indexOf("_");
      const qty = parseInt(rest.slice(0, us), 10) || 1;
      const itemId = rest.slice(us + 1);
      return handleConfirmButton(client, interaction, qty, itemId);
    }
    if (interaction.isButton() && cid === CANCEL_ID) {
      return handleCancelButton(client, interaction);
    }

    if (
      interaction.isButton() &&
      interaction.customId?.startsWith(EQUIP_BTN_PREFIX)
    ) {
      const invId = interaction.customId.slice(EQUIP_BTN_PREFIX.length);
      if (!isValidObjectId(invId)) return replyInvalidId(interaction);
      return handleEquipButton(client, interaction, invId);
    }

    if (
      interaction.isButton() &&
      interaction.customId?.startsWith(TITLE_OPEN_PREFIX)
    ) {
      const invId = interaction.customId.slice(TITLE_OPEN_PREFIX.length);
      if (!isValidObjectId(invId)) return replyInvalidId(interaction);
      return (interaction as ButtonInteraction).showModal(buildTitleModal(invId));
    }

    if (
      interaction.isStringSelectMenu() &&
      interaction.customId?.startsWith(EQUIP_SELECT_PREFIX)
    ) {
      const invId = (interaction as StringSelectMenuInteraction).values?.[0];
      if (!isValidObjectId(invId)) return replyInvalidId(interaction);
      return handleEquipFromInventorySelect(client, interaction, invId);
    }

    // 統一裝備選單：value = `<type>:<inventoryId>`。自訂稱號開彈窗設定文字，其餘直接裝備。
    if (interaction.isStringSelectMenu() && interaction.customId === UNIFIED_EQUIP_ID) {
      const raw = (interaction as StringSelectMenuInteraction).values?.[0] || "";
      const sep = raw.indexOf(":");
      const type = sep > 0 ? raw.slice(0, sep) : "";
      const invId = sep > 0 ? raw.slice(sep + 1) : "";
      if (!isValidObjectId(invId)) return replyInvalidId(interaction);
      if (type === "custom_title") {
        return interaction.showModal(buildTitleModal(invId));
      }
      return handleEquipFromInventorySelect(client, interaction, invId);
    }

    if (
      interaction.isStringSelectMenu() &&
      interaction.customId === TITLE_SELECT_ID
    ) {
      const invId = interaction.values?.[0];
      if (!isValidObjectId(invId)) return replyInvalidId(interaction);
      return interaction.showModal(buildTitleModal(invId));
    }

    if (
      interaction.isModalSubmit() &&
      interaction.customId?.startsWith(TITLE_MODAL_PREFIX)
    ) {
      const invId = interaction.customId.slice(TITLE_MODAL_PREFIX.length);
      if (!isValidObjectId(invId)) return replyInvalidId(interaction);
      return handleTitleModalSubmit(client, interaction, invId);
    }

    // 自訂卡號：按鈕開彈窗（需擁有贊助限定卡面）→ 送出寫入
    if (interaction.isButton() && cid === CARDNO_OPEN_ID) {
      if (
        !(await ownsDonorCard(client, interaction.user.id, interaction.guildId as string))
      ) {
        return interaction.reply({
          content: "🔒 自訂卡號是「贊助限定卡面」專屬功能。",
          flags: MessageFlags.Ephemeral,
        });
      }
      return (interaction as ButtonInteraction).showModal(buildCardNumberModal());
    }
    if (interaction.isModalSubmit() && cid === CARDNO_MODAL_ID) {
      return handleCardNumberModalSubmit(client, interaction);
    }

    if (interaction.isModalSubmit() && cid === CUSTOM_COLOR_MODAL_ID) {
      return handleCustomColorModalSubmit(client, interaction);
    }
  } catch (error) {
    logger.error(`handleShopInteraction:\n${error}\n${errStack(error)}`);
    try {
      if (interaction.deferred || interaction.replied) {
        await interaction.editReply({ content: "🔧 處理商店互動時發生錯誤" });
      } else if (
        interaction.isModalSubmit?.() ||
        interaction.isMessageComponent?.()
      ) {
        await interaction.reply({
          content: "🔧 處理商店互動時發生錯誤",
          flags: MessageFlags.Ephemeral,
        });
      }
    } catch (_) {
      /* noop */
    }
  }
}

// 派發表用：這支 handler 認的 customId 前綴（見 handlers/interactionRouter.ts）。
// 跟上面 gate 的判斷是同一組，改 gate 一定要一起改這裡；漏了的話
// handlers/interactionRouter.coverage.test.ts 會因為「沒有人接這個 customId」而失敗。
const customIdPrefixes = [
  CAT_SELECT_ID, NAV_PREFIX, BUY_PREFIX, QTY_BUY_MODAL_PREFIX, CONFIRM_PREFIX, CANCEL_ID,
  EQUIP_BTN_PREFIX, TITLE_OPEN_PREFIX, EQUIP_SELECT_PREFIX, UNIFIED_EQUIP_ID, TITLE_SELECT_ID,
  TITLE_MODAL_PREFIX, CARDNO_OPEN_ID, CARDNO_MODAL_ID, CUSTOM_COLOR_MODAL_ID,
] as const;

export = Object.assign(handleShopInteraction, { customIdPrefixes });
