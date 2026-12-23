// 烹飪工坊按鈕 handler：分類分頁切換 + 按鈕烹飪（先確認煤炭烤製＋份數，確認才下鍋）。
//
// customId：
//   cookTab_<userId>_<category>                  — 切換效果分類分頁
//   cookConfirm_<userId>_<recipeId>_<mode>_<amt> — 開啟確認步驟（選煤炭烤製＋份數）；mode: n(普通)/c(煤炭)，amt: 1/all
//   cookGo_<userId>_<recipeId>_<mode>_<amt>      — 確認後真正烹飪
//   cookCancel_<userId>_<category>               — 取消，回到廚房分頁

import "colors";
import { displayNameOf } from "../../utils/memberRoles";
import {
  MessageFlags,
  ModalBuilder,
  TextInputBuilder,
  TextInputStyle,
  ActionRowBuilder
} from "discord.js";

import { deferUpdateSafe } from "../../utils/safeAck";
import { fishing } from "../../config";
import * as cookService from "../../features/fishing/cookService";
import { getOrCreate } from "../../features/mining/miningProfile";
import * as cookView from "../../features/fishing/cookView";
import applyQuestHooks = require("../../features/quests/applyQuestHooks");
import { errStack } from "../../utils/errorInfo";
import type { ButtonInteraction, Client, ModalSubmitInteraction, StringSelectMenuInteraction } from "discord.js";


// 這支 handler 同時吃多種互動；isBtn / isSelect 之類的旗標在函式開頭就算好，
// TS 沒辦法在使用處跟著窄化，所以 values / fields / showModal 維持 as 轉型。
const {
  COOK_TAB_PREFIX,
  COOK_CONFIRM_PREFIX,
  COOK_GO_PREFIX,
  COOK_CANCEL_PREFIX,
  COOK_CUSTOM_PREFIX,
  COOK_MODAL_PREFIX,
  COOK_CAT_IDS,
  COOK_CATS,
} = cookView;

const COAL_YES = /^(是|要|y|yes|true|1|o|ok|煤炭)/i;

function parseOwnerAndRest(customId: string, prefix: string) {
  const rest = customId.slice(prefix.length);
  const sep = rest.indexOf("_");
  if (sep < 0) return { ownerId: rest, rest: "" };
  return { ownerId: rest.slice(0, sep), rest: rest.slice(sep + 1) };
}

// 由 buff.type 反查食譜所屬分類，刷新時停留在同一分頁。
function categoryForRecipe(recipeId: string) {
  const type = cookService.recipeOf(recipeId)?.buff?.type;
  const cat = type ? COOK_CATS.find((c) => c.types.includes(type)) : undefined;
  return cat?.id || "mine";
}

async function refreshKitchen(client: Client, interaction: ButtonInteraction | ModalSubmitInteraction | StringSelectMenuInteraction, category?: string) {
  const view = await cookView.buildWorkshopView(client, {
    userId: interaction.user.id,
    guildId: interaction.guildId as string,
    displayName:
      displayNameOf(
        interaction.member,
        interaction.user.displayName || interaction.user.username,
      ),
    category,
  });
  await interaction.editReply(view);
}

// 執行烹飪並回應（interaction 須已 deferUpdate）：成功/失敗 followUp（ephemeral）＋刷新廚房。
async function executeCook(client: Client, interaction: ButtonInteraction | ModalSubmitInteraction | StringSelectMenuInteraction, recipeId: string, useCoal: boolean, qty: number) {
  const recipe = cookService.recipeOf(recipeId);
  if (!recipe) return;
  const category = categoryForRecipe(recipeId);

  if (qty < 1) {
    await refreshKitchen(client, interaction, category).catch(() => {});
    return;
  }

  const result = await cookService.cook(client, {
    userId: interaction.user.id,
    guildId: interaction.guildId as string,
    recipeId,
    useCoal,
    qty,
  });

  if (!result.ok) {
    const errView = cookView.buildErrorView({ recipe, result });
    await interaction.followUp({
      ...errView,
      flags: ((errView.flags as number) || 0) | MessageFlags.Ephemeral,
    });
    await refreshKitchen(client, interaction, category).catch(() => {});
    return;
  }

  await interaction.followUp({
    ...cookView.buildSuccessView({ recipe, result, userId: interaction.user.id }),
    flags: MessageFlags.IsComponentsV2 | MessageFlags.Ephemeral,
  });
  await refreshKitchen(client, interaction, category).catch(() => {});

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
    [{ questId: "weekly_cook_50", delta: result.qty }],
  ).catch(() => {});
}

async function showCustomModal(client: Client, interaction: ButtonInteraction | ModalSubmitInteraction | StringSelectMenuInteraction, recipeId: string) {
  const recipe = cookService.recipeOf(recipeId);
  if (!recipe) return;
  const profile = await getOrCreate(client, interaction.user.id, interaction.guildId as string);
  const normalMax = cookService.maxCookable(profile, recipe, { useCoal: false });
  const coalMax = cookService.maxCookable(profile, recipe, { useCoal: true });

  const modal = new ModalBuilder()
    .setCustomId(`${COOK_MODAL_PREFIX}${recipeId}`)
    .setTitle(`烹飪 ${recipe.name}`.slice(0, 45));

  const qtyInput = new TextInputBuilder()
    .setCustomId("qty")
    .setLabel("份數")
    .setStyle(TextInputStyle.Short)
    .setPlaceholder(`輸入數字（目前最多可煮 ${normalMax} 份）`)
    .setValue("1")
    .setRequired(true)
    .setMaxLength(6);

  const coalInput = new TextInputBuilder()
    .setCustomId("coal")
    .setLabel(`煤炭烤製？每份 ${recipe.coalFuel} 煤炭・最多 ${coalMax} 份`.slice(0, 45))
    .setStyle(TextInputStyle.Short)
    .setPlaceholder("輸入「是」啟用煤炭烤製，留空為普通")
    .setRequired(false)
    .setMaxLength(4);

  modal.addComponents(
    new ActionRowBuilder<TextInputBuilder>().addComponents(qtyInput),
    new ActionRowBuilder<TextInputBuilder>().addComponents(coalInput),
  );

  await (interaction as ButtonInteraction).showModal(modal);
}

async function handleCookButton(client: Client, interaction: ButtonInteraction | ModalSubmitInteraction | StringSelectMenuInteraction) {
  // ── Modal 送出：自訂份數 ───────────────────────────────────────────────────
  if (interaction.isModalSubmit()) {
    if (!interaction.customId.startsWith(COOK_MODAL_PREFIX)) return;
    const recipeId = interaction.customId.slice(COOK_MODAL_PREFIX.length);
    const recipe = cookService.recipeOf(recipeId);
    if (!recipe) return;

    const qtyRaw = ((interaction as ModalSubmitInteraction).fields.getTextInputValue("qty") || "").trim();
    const coalRaw = ((interaction as ModalSubmitInteraction).fields.getTextInputValue("coal") || "").trim();
    const qty = Number.parseInt(qtyRaw, 10);
    const useCoal = coalRaw !== "" && COAL_YES.test(coalRaw);

    if (!Number.isInteger(qty) || qty < 1) {
      return interaction.reply({
        content: `❌ 份數要填正整數（你填了「${qtyRaw || "空白"}」）。`,
        flags: MessageFlags.Ephemeral,
      });
    }

    if (!(await deferUpdateSafe(interaction))) return;
    try {
      await executeCook(client, interaction, recipeId, useCoal, qty);
    } catch (err) {
      console.log(`[ERROR] cookModal handler:\n${err}\n${errStack(err)}`.red);
    }
    return;
  }

  // 分類分頁切換（StringSelectMenu）
  if (
    interaction.isStringSelectMenu?.() &&
    interaction.customId.startsWith(COOK_TAB_PREFIX)
  ) {
    const ownerId = interaction.customId.slice(COOK_TAB_PREFIX.length);
    if (interaction.user.id !== ownerId) {
      return interaction.reply({ content: "❌ 這不是你的廚房！", flags: MessageFlags.Ephemeral });
    }
    const category = (interaction as StringSelectMenuInteraction).values?.[0];
    if (!COOK_CAT_IDS.includes(category)) return;
    if (!(await deferUpdateSafe(interaction))) return;
    try {
      await refreshKitchen(client, interaction, category);
    } catch (err) {
      console.log(`[ERROR] cookTab handler:\n${err}\n${errStack(err)}`.red);
    }
    return;
  }

  if (!interaction.isButton()) return;
  const { customId } = interaction;

  // 自訂份數 → 開 modal（不可先 defer，showModal 必須是首個回應）
  if (customId.startsWith(COOK_CUSTOM_PREFIX)) {
    const { ownerId, rest: recipeId } = parseOwnerAndRest(customId, COOK_CUSTOM_PREFIX);
    if (interaction.user.id !== ownerId) {
      return interaction.reply({ content: "❌ 這不是你的廚房！", flags: MessageFlags.Ephemeral });
    }
    try {
      await showCustomModal(client, interaction, recipeId);
    } catch (err) {
      console.log(`[ERROR] cookCustom handler:\n${err}\n${errStack(err)}`.red);
    }
    return;
  }

  // 確認步驟：按下「烹飪 ×1 / 全部」或切換煤炭烤製 → 顯示確認 Container（尚未下鍋）
  if (customId.startsWith(COOK_CONFIRM_PREFIX)) {
    const { ownerId, rest } = parseOwnerAndRest(customId, COOK_CONFIRM_PREFIX);
    if (interaction.user.id !== ownerId) {
      return interaction.reply({ content: "❌ 這不是你的廚房！", flags: MessageFlags.Ephemeral });
    }
    const parts = rest.split("_");
    const qtySpec = parts.pop();
    const mode = parts.pop();
    const recipeId = parts.join("_");
    const recipe = cookService.recipeOf(recipeId);
    // customId 由這支 bot 自己產，mode / 份數必定在
    if (!recipe || !mode || !qtySpec) return;

    if (!(await deferUpdateSafe(interaction))) return;
    try {
      const profile = await getOrCreate(client, interaction.user.id, interaction.guildId as string);
      const view = cookView.buildConfirmView({
        recipe,
        recipeId,
        profile,
        userId: interaction.user.id,
        category: categoryForRecipe(recipeId),
        mode,
        qtySpec,
      });
      await interaction.editReply(view);
    } catch (err) {
      console.log(`[ERROR] cookConfirm handler:\n${err}\n${errStack(err)}`.red);
    }
    return;
  }

  // 確認後真正烹飪
  if (customId.startsWith(COOK_GO_PREFIX)) {
    const { ownerId, rest } = parseOwnerAndRest(customId, COOK_GO_PREFIX);
    if (interaction.user.id !== ownerId) {
      return interaction.reply({ content: "❌ 這不是你的廚房！", flags: MessageFlags.Ephemeral });
    }
    const parts = rest.split("_");
    const qtySpec = parts.pop();
    const mode = parts.pop();
    const recipeId = parts.join("_");
    const recipe = cookService.recipeOf(recipeId);
    // customId 由這支 bot 自己產，mode / 份數必定在
    if (!recipe || !mode || !qtySpec) return;

    if (!(await deferUpdateSafe(interaction))) return;
    try {
      const useCoal = mode === "c";
      let qty = 1;
      if (qtySpec === "all") {
        const profile = await getOrCreate(client, interaction.user.id, interaction.guildId as string);
        qty = cookService.maxCookable(profile, recipe, { useCoal });
      } else {
        qty = Math.max(1, Number.parseInt(qtySpec, 10) || 1);
      }
      await executeCook(client, interaction, recipeId, useCoal, qty);
    } catch (err) {
      console.log(`[ERROR] cookGo handler:\n${err}\n${errStack(err)}`.red);
    }
    return;
  }

  // 取消確認 → 回到廚房分頁
  if (customId.startsWith(COOK_CANCEL_PREFIX)) {
    const { ownerId, rest: category } = parseOwnerAndRest(customId, COOK_CANCEL_PREFIX);
    if (interaction.user.id !== ownerId) {
      return interaction.reply({ content: "❌ 這不是你的廚房！", flags: MessageFlags.Ephemeral });
    }
    if (!(await deferUpdateSafe(interaction))) return;
    try {
      await refreshKitchen(client, interaction, COOK_CAT_IDS.includes(category) ? category : undefined);
    } catch (err) {
      console.log(`[ERROR] cookCancel handler:\n${err}\n${errStack(err)}`.red);
    }
    return;
  }
}

// 派發表用：這支 handler 認的 customId 前綴（見 handlers/interactionRouter.ts）。
// 跟上面 gate 的判斷是同一組，改 gate 一定要一起改這裡；漏了的話
// handlers/interactionRouter.coverage.test.ts 會因為「沒有人接這個 customId」而失敗。
const customIdPrefixes = [
  COOK_TAB_PREFIX, COOK_CONFIRM_PREFIX, COOK_GO_PREFIX, COOK_CANCEL_PREFIX,
  COOK_CUSTOM_PREFIX, COOK_MODAL_PREFIX,
] as const;

export = Object.assign(handleCookButton, { customIdPrefixes });
