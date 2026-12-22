import "colors";
import {
  ContainerBuilder,
  TextDisplayBuilder,
  SeparatorBuilder,
  ActionRowBuilder,
  ButtonBuilder,
  ButtonStyle,
  StringSelectMenuBuilder,
  MessageFlags,
} from "discord.js";
import type { InteractionReplyOptions } from "discord.js";

import { fishing } from "../../config";
import * as foodBag from "./foodBag";
import type { FreshFoodItem } from "./foodBag";
import type { CookRecipe, FoodBuffPreview, UseFoodResult } from "./cookService";
import type { ActiveFoodBuff, FoodBuffType, MiningProfile } from "../../types/db";

const recipeTable = (): Record<string, CookRecipe> =>
  (fishing?.recipes || {}) as unknown as Record<string, CookRecipe>;

// customId prefix（給 handler / cook 成功訊息共用）
export const OPEN_PREFIX     = "food_open_";     // food_open_<userId>
export const USE_ONE_PREFIX  = "food_useone_";   // food_useone_<userId>_<instanceId>
export const USE_OK_PREFIX   = "food_useok_";    // food_useok_<userId>_<instanceId>
export const USE_CANCEL_PREFIX = "food_usecancel_"; // food_usecancel_<userId>
// 次數型食物：選份數食用（recipeId 內含底線，故 qty 一律放在 recipeId 前面）
export const QTY_OPEN_PREFIX = "food_useqty_";   // food_useqty_<userId>_<recipeId>
export const QTY_SELECT_PREFIX = "food_qtysel_"; // food_qtysel_<userId>_<recipeId>（value = qty）
export const QTY_OK_PREFIX   = "food_qtyok_";    // food_qtyok_<userId>_<qty>_<recipeId>

export function freshnessTag(fresh: number): string {
  const pct = Math.round(fresh * 100);
  if (fresh >= 0.8) return `🟢 新鮮（${pct}%）`;
  if (fresh >= 0.5) return `🟡 普通（${pct}%）`;
  if (fresh >= 0.2) return `🟠 偏舊（${pct}%）`;
  return `🔴 快壞了（${pct}%）`;
}

// value 可能是 undefined（呼叫端是 buffDef?.value，食譜沒有 buff 時就會這樣），
// 此時輸出會是 "+NaN%"。這一批只做轉換，維持原行為不動。
export function buffShortDesc(
  type: FoodBuffType | string | undefined,
  value: number | undefined,
): string {
  const v = value as number;
  if (type === "work_income") return `打工收入 +${Math.round(v * 100)}%`;
  if (type === "dungeon_atk") return `地下城 ATK +${Math.round(v)}`;
  if (type === "mine_luck") return `挖礦幸運 +${Math.round(v * 100)}%`;
  if (type === "all_boost") return `全屬性 +${Math.round(v * 100)}%`;
  if (type === "fish_fortune") return `釣魚成功率 +${Math.round(v * 100)}%`;
  if (type === "farm_yield") return `農場收成 +${Math.round(v * 100)}%`;
  return `${type}`;
}

// okCustomId：確認覆蓋後要觸發的按鈕 customId（單份走 instance、多份走 qty+recipe）。
export function buildOverwriteConfirmView({
  userId,
  existingBuffs,
  preview,
  okCustomId,
  qty = 1,
}: {
  userId: string;
  existingBuffs: ActiveFoodBuff[];
  preview: FoodBuffPreview;
  okCustomId: string;
  qty?: number;
}): InteractionReplyOptions {
  const recipe = preview.recipe;
  const newDesc = buffShortDesc(preview.type, preview.value);
  const existingLines = existingBuffs.map((b) => {
    const desc = buffShortDesc(b.type, b.value);
    const dur =
      b.uses_left != null
        ? `剩 ${b.uses_left} 次`
        : b.expires_at
          ? `<t:${Math.floor(b.expires_at / 1000)}:R> 到期`
          : "";
    return `・${desc}${dur ? `（${dur}）` : ""}`;
  });
  const baseDesc = buffShortDesc(preview.type, preview.baseValue);
  const freshPct = Math.round(preview.freshness * 100);
  const isAllBoost = preview.type === "all_boost";
  const conflictNote = isAllBoost
    ? "全屬性與其他單屬性 buff 互斥"
    : existingBuffs.some((b) => b.type === "all_boost")
      ? "單屬性與全屬性 buff 互斥"
      : "同類型 buff 互斥";
  const qtyLabel = qty > 1 ? ` ×${qty} 份` : "";

  const container = new ContainerBuilder()
    .setAccentColor(0xe67e22)
    .addTextDisplayComponents(
      new TextDisplayBuilder().setContent(`# ⚠️ 食用會覆蓋現有效果`)
    )
    .addSeparatorComponents(new SeparatorBuilder())
    .addTextDisplayComponents(
      new TextDisplayBuilder().setContent(
        `**目前生效**：\n${existingLines.join("\n")}\n` +
        `**即將食用**：${recipe.emoji} ${recipe.name}${qtyLabel} → ${newDesc}\n` +
        `-# 新鮮度 ${freshPct}%（最強為 ${baseDesc}）・${conflictNote}\n\n` +
        `食用後**上述效果會全部被覆蓋**，要繼續嗎？`
      )
    )
    .addActionRowComponents(
      new ActionRowBuilder<ButtonBuilder>().addComponents(
        new ButtonBuilder()
          .setCustomId(okCustomId)
          .setLabel("✅ 確認食用（覆蓋）")
          .setStyle(ButtonStyle.Success),
        new ButtonBuilder()
          .setCustomId(`${USE_CANCEL_PREFIX}${userId}`)
          .setLabel("❌ 取消")
          .setStyle(ButtonStyle.Secondary)
      )
    );

  return { components: [container], flags: MessageFlags.IsComponentsV2 | MessageFlags.Ephemeral };
}

// 次數型食物選份數食用的中間視圖（StringSelect 選 1..N 份）。
export function buildQtyChooserView({
  userId,
  recipeId,
  recipe,
  items,
}: {
  userId: string;
  recipeId: string;
  recipe: CookRecipe;
  items: FreshFoodItem[];
}): InteractionReplyOptions {
  const oldest = items[0];
  const buffDef = oldest.useCoal && (recipe.coalFuel || 0) > 0 && recipe.coalBuff
    ? recipe.coalBuff
    : recipe.buff;
  const usesPer = buffDef?.uses || 1;
  const total = items.length;
  const maxPick = Math.min(total, 25);

  const options: { label: string; description: string; value: string }[] = [];
  for (let n = 1; n <= maxPick; n++) {
    options.push({
      label: `食用 ${n} 份`,
      description: `累計 +${n * usesPer} 次效果`,
      value: String(n),
    });
  }

  const container = new ContainerBuilder()
    .setAccentColor(0x2ecc71)
    .addTextDisplayComponents(
      new TextDisplayBuilder().setContent(
        `# 🍽️ ${recipe.emoji} ${recipe.name}：要吃幾份？`
      )
    )
    .addSeparatorComponents(new SeparatorBuilder())
    .addTextDisplayComponents(
      new TextDisplayBuilder().setContent(
        `**效果**：${buffDef?.label || buffShortDesc(buffDef?.type, buffDef?.value)}\n` +
        `-# 每份 +${usesPer} 次，可累計。倉庫共有 ${total} 份，` +
        `會從最舊那份開始吃${total > 25 ? "（一次最多選 25 份）" : ""}。`
      )
    )
    .addActionRowComponents(
      new ActionRowBuilder<StringSelectMenuBuilder>().addComponents(
        new StringSelectMenuBuilder()
          .setCustomId(`${QTY_SELECT_PREFIX}${userId}_${recipeId}`)
          .setPlaceholder("選擇食用份數")
          .addOptions(options)
      )
    )
    .addActionRowComponents(
      new ActionRowBuilder<ButtonBuilder>().addComponents(
        new ButtonBuilder()
          .setCustomId(`${USE_CANCEL_PREFIX}${userId}`)
          .setLabel("❌ 取消")
          .setStyle(ButtonStyle.Secondary)
      )
    );

  return { components: [container], flags: MessageFlags.IsComponentsV2 | MessageFlags.Ephemeral };
}

export function buildUseSuccessView({
  userId,
  result,
}: {
  userId: string;
  result: Extract<UseFoodResult, { ok: true }>;
}): InteractionReplyOptions {
  const { preview, newBuff, overwritten, accumulated, qty = 1 } = result;
  const recipe = preview.recipe;
  const freshPct = Math.round(preview.freshness * 100);
  const desc = buffShortDesc(newBuff.type, newBuff.value);
  let duration = "";
  if (newBuff.uses_left != null) duration = `（共 ${newBuff.uses_left} 次）`;
  else if (newBuff.expires_at) duration = `（<t:${Math.floor(newBuff.expires_at / 1000)}:R> 到期）`;
  const qtyTitle = qty > 1 ? ` ×${qty}` : "";
  const note = accumulated
    ? "・已累計到現有效果"
    : overwritten
      ? "・已覆蓋舊效果"
      : "";

  const container = new ContainerBuilder()
    .setAccentColor(0x2ecc71)
    .addTextDisplayComponents(
      new TextDisplayBuilder().setContent(
        `# 🍽️ 享用 ${recipe.emoji} ${recipe.name}${qtyTitle}！`
      )
    )
    .addSeparatorComponents(new SeparatorBuilder())
    .addTextDisplayComponents(
      new TextDisplayBuilder().setContent(
        `✨ **效果**：${desc}${duration}\n` +
        `-# 食用當下新鮮度 ${freshPct}%${note}`
      )
    )
    .addActionRowComponents(
      new ActionRowBuilder<ButtonBuilder>().addComponents(
        new ButtonBuilder()
          .setCustomId(`${OPEN_PREFIX}${userId}`)
          .setLabel("🥡 返回食物倉庫")
          .setStyle(ButtonStyle.Secondary)
      )
    );

  return { components: [container], flags: MessageFlags.IsComponentsV2 | MessageFlags.Ephemeral };
}

export function buildBagView({
  userId,
  profile,
  sweepInfo,
}: {
  userId: string;
  profile: MiningProfile;
  sweepInfo?: { removed: number } | null;
}): InteractionReplyOptions {
  const recipes = recipeTable();
  const fresh = foodBag.listFresh(profile);
  const groups = foodBag.groupByRecipe(fresh);

  const container = new ContainerBuilder()
    .setAccentColor(0xf1c40f)
    .addTextDisplayComponents(
      new TextDisplayBuilder().setContent(
        `# 🥡 食物倉庫（${fresh.length} 份）`
      )
    );

  const sweptAway = sweepInfo?.removed || 0;
  if (sweptAway > 0) {
    container.addTextDisplayComponents(
      new TextDisplayBuilder().setContent(
        `-# 🗑 剛清掉 ${sweptAway} 份腐壞食物 → +${sweptAway} 廚餘堆肥`
      )
    );
  }

  if (groups.size === 0) {
    container
      .addSeparatorComponents(new SeparatorBuilder())
      .addTextDisplayComponents(
        new TextDisplayBuilder().setContent(
          `📭 倉庫是空的。\n用 \`/烹飪 <食物>\` 做幾份囤起來吧！`
        )
      );
    return { components: [container], flags: MessageFlags.IsComponentsV2 | MessageFlags.Ephemeral };
  }

  container.addSeparatorComponents(new SeparatorBuilder());

  // 按平均新鮮度由低到高排（最該優先吃的在上面）
  const entries = [...groups.entries()].map(([rid, arr]) => {
    const avg = arr.reduce((s, it) => s + it.freshness, 0) / arr.length;
    return { recipeId: rid, items: arr, avg };
  });
  entries.sort((a, b) => a.avg - b.avg);

  for (const { recipeId, items } of entries) {
    const recipe = recipes[recipeId];
    if (!recipe) continue;
    const oldest = items[0];
    const newest = items[items.length - 1];
    const oldestPct = Math.round(oldest.freshness * 100);
    const newestPct = Math.round(newest.freshness * 100);

    const buffDef = oldest.useCoal && (recipe.coalFuel || 0) > 0 && recipe.coalBuff
      ? recipe.coalBuff
      : recipe.buff;
    const effectFull = buffDef?.label || buffShortDesc(buffDef?.type, buffDef?.value);
    const isUseBased = buffDef?.uses != null;

    const rangeText = items.length === 1
      ? freshnessTag(oldest.freshness)
      : `最舊 ${oldestPct}% ～ 最新 ${newestPct}%`;
    const hint = isUseBased
      ? "-# 次數型可累計；多份時可選要吃幾份（從最舊開始）"
      : `-# 食用會挑「最舊那份」（${oldestPct}%）`;

    container.addTextDisplayComponents(
      new TextDisplayBuilder().setContent(
        `## ${recipe.emoji} ${recipe.name}　×${items.length}${oldest.useCoal ? " 🔥" : ""}\n` +
        `**新鮮度**：${rangeText}\n` +
        `**效果**：${effectFull}\n` +
        hint
      )
    );

    // 次數型且有多份 → 選份數食用；否則單份食用最舊那份。
    if (isUseBased && items.length > 1) {
      container.addActionRowComponents(
        new ActionRowBuilder<ButtonBuilder>().addComponents(
          new ButtonBuilder()
            .setCustomId(`${QTY_OPEN_PREFIX}${userId}_${recipeId}`)
            .setLabel(`🍽️ 選份數食用（1–${items.length} 份）`)
            .setStyle(ButtonStyle.Success)
        )
      );
    } else {
      container.addActionRowComponents(
        new ActionRowBuilder<ButtonBuilder>().addComponents(
          new ButtonBuilder()
            .setCustomId(`${USE_ONE_PREFIX}${userId}_${oldest.id}`)
            .setLabel(`✨ 食用 1 份（${oldestPct}%）`)
            .setStyle(ButtonStyle.Success)
        )
      );
    }
  }

  container
    .addSeparatorComponents(new SeparatorBuilder())
    .addTextDisplayComponents(
      new TextDisplayBuilder().setContent(
        `-# 新鮮度會隨時間衰減（普通食物 7 天歸零、煤炭烤製 ×${fishing.foodStorage?.coalMultiplier || 1.5}）。\n` +
        `-# 歸零的食物會自動轉成廚餘堆肥，下次打開倉庫時清理。`
      )
    );

  return { components: [container], flags: MessageFlags.IsComponentsV2 | MessageFlags.Ephemeral };
}

export function buildCanceledView(): InteractionReplyOptions {
  const container = new ContainerBuilder()
    .setAccentColor(0x95a5a6)
    .addTextDisplayComponents(
      new TextDisplayBuilder().setContent(`# ❌ 已取消食用\n食物還在倉庫裡，可以晚點再用。`)
    );
  return { components: [container], flags: MessageFlags.IsComponentsV2 | MessageFlags.Ephemeral };
}

// reason 省略 = 未知失敗（handleFoodBagButton 的 catch-all 就是這樣呼叫），走最後的通用訊息。
export function buildErrorView(reason?: string): InteractionReplyOptions {
  const text =
    reason === "spoiled" ? "這份食物已經腐壞，無法食用（下次打開倉庫會被清成堆肥）。"
    : reason === "not_found" ? "這份食物已經不在你的倉庫了。"
    : reason === "invalid_recipe" ? "找不到這份食物對應的食譜。"
    : reason === "disabled" ? "🔧 釣魚／烹飪系統尚未啟動。"
    : "🔧 食用失敗，請稍後再試。";
  const container = new ContainerBuilder()
    .setAccentColor(0xe74c3c)
    .addTextDisplayComponents(
      new TextDisplayBuilder().setContent(`# ❌ 無法食用\n${text}`)
    );
  return { components: [container], flags: MessageFlags.IsComponentsV2 | MessageFlags.Ephemeral };
}
