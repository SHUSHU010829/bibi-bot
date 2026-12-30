import {
  ContainerBuilder,
  TextDisplayBuilder,
  SeparatorBuilder,
  ActionRowBuilder,
  ButtonBuilder,
  ButtonStyle,
} from "discord.js";
import { farming } from "../../config";
import { dailyPaidBlocks } from "./trapTiers";
import { resolveLiveStatus } from "./farmService";
import { bagStatusLine } from "../mining/bagStatus";
import type { FarmPlotDoc } from "../../types/db";

interface CropDefLike {
  emoji?: string;
  name?: string;
}

/** buildHarvestAllContainer 只讀 harvestAllCrops 結果的這幾個欄位 */
interface HarvestResultLike {
  crop: string | null;
  cropDef: CropDefLike;
  coins?: number;
  harvestCount?: number;
  worldYieldCountBonus?: number;
  bonusDrops?: Array<{ kind: string; amount: number }>;
  veggieBagUsed?: number;
  veggieBagCap?: number;
}

const ACCENT = {
  empty: 0x95a5a6,
  growing: 0x4a90a4,
  ready: 0x2ecc71,
  rotted: 0x7f4a2f,
  raided: 0xe74c3c,
};

function statusBadge(plot: FarmPlotDoc): string {
  const now = Date.now();
  if (!plot.crop) return "🟫 空地";
  if (plot.status === "rotted") return "🥀 已枯萎";
  if (plot.status === "raided") return `${plot.raid?.monsterEmoji || "👾"} 被入侵！`;
  if (plot.status === "ready") return "🌟 可收成";
  if (plot.ready_at) {
    const epoch = Math.floor(plot.ready_at / 1000);
    return `🌱 成熟：<t:${epoch}:R>`;
  }
  return "🌱 成長中";
}

export function plotLine(plot: FarmPlotDoc): string {
  const idx = plot.plotIndex + 1;
  if (!plot.crop) {
    return `**地塊 ${idx}**　🟫 空地（可種植）`;
  }
  const cropDef = (farming.crops as Record<string, { name?: string; emoji?: string } | undefined>)?.[plot.crop] || {};
  const cropName = `${cropDef.emoji || "🌱"} ${cropDef.name || plot.crop}`;
  let extra = "";
  const yieldBonus = plot.yield_bonus_pct || 0;
  if (yieldBonus > 0) {
    extra += `　・收成 +${Math.round(yieldBonus * 100)}%`;
  }
  if (plot.expires_at && plot.status === "ready") {
    const epoch = Math.floor(plot.expires_at / 1000);
    extra += `　・凋萎於 <t:${epoch}:R>`;
  }
  return `**地塊 ${idx}**　${cropName}　${statusBadge(plot)}${extra}`;
}

// 依地塊狀態決定底下要顯示哪些按鈕（成熟 → 收成；空 → 種植；成長中 → 施肥）
// stamina=0 + 被入侵時，把防禦按鈕替換成「設陷阱」備案（30% 救回作物）。
export function plotButtonRow(
  plot: FarmPlotDoc,
  userId: string,
  { stamina }: { stamina?: number } = {},
): ActionRowBuilder<ButtonBuilder> {
  const row = new ActionRowBuilder<ButtonBuilder>();
  if (!plot.crop || plot.status === "rotted") {
    row.addComponents(
      new ButtonBuilder()
        .setCustomId(`farm_plant_${userId}_${plot.plotIndex}`)
        .setLabel(plot.status === "rotted" ? "清掉並種植" : "種植")
        .setEmoji("🌱")
        .setStyle(ButtonStyle.Primary),
    );
  } else if (plot.status === "ready") {
    row.addComponents(
      new ButtonBuilder()
        .setCustomId(`farm_harvest_${userId}_${plot.plotIndex}`)
        .setLabel("收成")
        .setEmoji("🌟")
        .setStyle(ButtonStyle.Success),
    );
  } else if (plot.status === "raided") {
    if (stamina === 0) {
      row.addComponents(
        new ButtonBuilder()
          .setCustomId(`farm_trap_${userId}_${plot.plotIndex}`)
          .setLabel("設陷阱（沒體力備案・30% 機率救回）")
          .setEmoji("🪤")
          .setStyle(ButtonStyle.Secondary),
      );
    } else {
      row.addComponents(
        new ButtonBuilder()
          .setCustomId(`farm_defend_${userId}_${plot.plotIndex}`)
          .setLabel("防禦（耗 1 體力 + 武器）")
          .setEmoji("⚔️")
          .setStyle(ButtonStyle.Danger),
      );
    }
  } else {
    // growing
    row.addComponents(
      new ButtonBuilder()
        .setCustomId(`farm_fert_${userId}_${plot.plotIndex}`)
        .setLabel("施肥")
        .setEmoji("💧")
        .setStyle(ButtonStyle.Secondary),
    );
  }
  return row;
}

// 主畫面：每塊地一個獨立區塊 + 緊接該地塊的 ActionRow（符合 UX 規則 #1）
export function buildFarmContainer({
  plots,
  userId,
  plotCount,
  maxPlots,
  stamina,
  trapBlocksRemaining,
  trapBlocksUsedThisOpen,
  trapBlocksBlocked,
  trapFailures = 0,
  trapHoldings = [],
  trapCoins = 0,
  trapUnpaid = 0,
  trapsOn = true,
  foodYieldPct = 0,
  worldYieldPct = 0,
}: {
  plots: FarmPlotDoc[];
  userId: string;
  plotCount: number;
  maxPlots: number;
  stamina?: number;
  trapBlocksRemaining?: number;
  trapBlocksUsedThisOpen?: number;
  trapBlocksBlocked?: number;
  trapFailures?: number;
  trapHoldings?: string[];
  trapCoins?: number;
  trapUnpaid?: number;
  trapsOn?: boolean;
  foodYieldPct?: number;
  worldYieldPct?: number;
}): ContainerBuilder {
  const now = Date.now();
  const resolvedPlots = plots.map((p) => resolveLiveStatus(p, now));
  const readyCount = resolvedPlots.filter((p) => p.status === "ready").length;
  const rottedCount = resolvedPlots.filter((p) => p.crop && p.status === "rotted").length;
  const accent =
    readyCount > 0 ? ACCENT.ready : (resolvedPlots.some((p) => p.status === "raided") ? ACCENT.raided : ACCENT.growing);

  const container = new ContainerBuilder()
    .setAccentColor(accent)
    .addTextDisplayComponents(
      new TextDisplayBuilder().setContent(
        `# 🌾 你的農場（${plotCount} / ${maxPlots} 格${readyCount > 0 ? ` ・ 🌟 ${readyCount} 塊可收成` : ""}${rottedCount > 0 ? ` ・ 🥀 ${rottedCount} 塊已枯萎` : ""}）`,
      ),
    );

  if (foodYieldPct > 0 || worldYieldPct > 0) {
    const parts: string[] = [];
    if (foodYieldPct > 0) parts.push(`🍱 食物 +${Math.round(foodYieldPct * 100)}%`);
    if (worldYieldPct > 0) parts.push(`🌍 世界活動 +${Math.round(worldYieldPct * 100)}%`);
    container.addTextDisplayComponents(
      new TextDisplayBuilder().setContent(
        `-# 全農場收成加成（疊加在地塊肥料 % 之上）：${parts.join("　・　")}`,
      ),
    );
  }

  if ((trapBlocksRemaining || 0) > 0 || (trapBlocksUsedThisOpen || 0) > 0) {
    const lines: string[] = [];
    const blocked = trapBlocksBlocked ?? trapBlocksUsedThisOpen ?? 0;
    if (blocked > 0) {
      lines.push(`🪤 **陷阱抵擋了 ${blocked} 次來犯**${trapCoins > 0 ? `，拿到 **+${trapCoins.toLocaleString()}** 幣` : ""}`);
      lines.push("-# 自己打贏可以拿全部，要自己打就到 /背包 的農場頁關閉陷阱");
      if (trapUnpaid > 0) lines.push(`-# 陷阱逼幣每天最多領 ${dailyPaidBlocks()} 次，有 ${trapUnpaid} 次沒拿到`);
    }
    // 簡易陷阱會失效，不講的話玩家會以為「明明有陷阱還被偷襲」是 bug
    if (trapFailures > 0) {
      lines.push(`💥 **有 ${trapFailures} 個簡易陷阱沒夾住**，該地塊仍被入侵`);
    }
    if (!trapsOn) {
      lines.push("-# 🪤 陷阱目前關閉，怪物來了要自己打。到 /背包 的農場頁可以打開");
    } else if (trapHoldings.length) {
      lines.push(`-# 剩餘保護：${trapHoldings.join("・")}`);
    } else if ((trapBlocksRemaining || 0) > 0) {
      lines.push(`-# 陷阱剩餘 ${trapBlocksRemaining} 次保護`);
    } else {
      lines.push("🪤 **陷阱已全部用完**，之後的來犯要自己防禦\n-# 到 /工坊 用損壞的陷阱碎片再合成幾個。");
    }
    container.addTextDisplayComponents(new TextDisplayBuilder().setContent(lines.join("\n")));
  }
  container.addSeparatorComponents(new SeparatorBuilder());

  const emptyCount = resolvedPlots.filter((p) => !p.crop || p.status === "rotted").length;
  const growingCount = resolvedPlots.filter((p) => p.crop && p.status === "growing").length;
  if (readyCount >= 2 || rottedCount >= 1 || emptyCount >= 2 || growingCount >= 2) {
    const bulkRow = new ActionRowBuilder<ButtonBuilder>();
    if (readyCount >= 2) {
      bulkRow.addComponents(
        new ButtonBuilder()
          .setCustomId(`farm_harvestall_${userId}`)
          .setLabel(`一鍵收成全部（${readyCount} 塊）`)
          .setEmoji("🌟")
          .setStyle(ButtonStyle.Success),
      );
    }
    if (rottedCount >= 1) {
      bulkRow.addComponents(
        new ButtonBuilder()
          .setCustomId(`farm_clearrotted_${userId}`)
          .setLabel(`一鍵清除枯萎（${rottedCount} 塊）`)
          .setEmoji("🥀")
          .setStyle(ButtonStyle.Danger),
      );
    }
    if (growingCount >= 2) {
      bulkRow.addComponents(
        new ButtonBuilder()
          .setCustomId(`farm_fertall_${userId}`)
          .setLabel(`一鍵施肥成長中（${growingCount} 塊）`)
          .setEmoji("💧")
          .setStyle(ButtonStyle.Secondary),
      );
    }
    if (emptyCount >= 2) {
      bulkRow.addComponents(
        new ButtonBuilder()
          .setCustomId(`farm_plantall_${userId}`)
          .setLabel(`一鍵種植全部（${emptyCount} 塊）`)
          .setEmoji("🌱")
          .setStyle(ButtonStyle.Primary),
      );
    }
    container.addActionRowComponents(bulkRow);
    container.addSeparatorComponents(new SeparatorBuilder());
  }

  for (const p of resolvedPlots) {
    container.addTextDisplayComponents(new TextDisplayBuilder().setContent(plotLine(p)));
    container.addActionRowComponents(plotButtonRow(p, userId, { stamina }));
  }

  container.addSeparatorComponents(new SeparatorBuilder());
  container.addTextDisplayComponents(
    new TextDisplayBuilder().setContent(
      "-# 💡 點各地塊下方按鈕即可種植／收成／施肥，底部按鈕可一鍵操作與擴建",
    ),
  );

  // 擴建快捷
  if (plotCount < maxPlots) {
    container.addActionRowComponents(
      new ActionRowBuilder<ButtonBuilder>().addComponents(
        new ButtonBuilder()
          .setCustomId(`farm_expand_${userId}`)
          .setLabel("擴建農場")
          .setEmoji("🏗️")
          .setStyle(ButtonStyle.Secondary),
      ),
    );
  }

  return container;
}

// 成功訊息（Container），附「回到農場」快捷按鈕。收成／施肥／防禦等結果共用。
export function buildSuccessContainer(
  title: string,
  body: string,
  userId: string,
  accent = 0x2ecc71,
): ContainerBuilder {
  return new ContainerBuilder()
    .setAccentColor(accent)
    .addTextDisplayComponents(new TextDisplayBuilder().setContent(`# ${title}`))
    .addSeparatorComponents(new SeparatorBuilder())
    .addTextDisplayComponents(new TextDisplayBuilder().setContent(body))
    .addActionRowComponents(
      new ActionRowBuilder<ButtonBuilder>().addComponents(
        new ButtonBuilder()
          .setCustomId(`farm_view_${userId}`)
          .setLabel("回到農場")
          .setEmoji("🌾")
          .setStyle(ButtonStyle.Secondary),
      ),
    );
}

// 一鍵收成結果 Container（純呈現）：把多塊地的收成聚合成作物明細＋總收益。
// /農場 收成（免填地塊）與農場面板的「一鍵收成」按鈕共用同一份，避免兩邊各印一次而漏更新。
export function buildHarvestAllContainer({
  results,
  bagFull,
  userId,
  xpGained = 0,
  trapCoins = 0,
}: {
  results: HarvestResultLike[];
  bagFull?: { used: number; cap: number } | null;
  userId: string;
  xpGained?: number;
  trapCoins?: number;
}): ContainerBuilder {
  const cropAgg = new Map<string | null, { def: CropDefLike; count: number; coins: number }>();
  let totalCoins = 0;
  let totalWorldBonus = 0;
  const bonusAgg = new Map<string, number>();
  for (const r of results) {
    totalCoins += r.coins || 0;
    totalWorldBonus += r.worldYieldCountBonus || 0;
    const entry = cropAgg.get(r.crop) || { def: r.cropDef, count: 0, coins: 0 };
    entry.count += r.harvestCount || 1;
    entry.coins += r.coins || 0;
    cropAgg.set(r.crop, entry);
    for (const d of r.bonusDrops || []) {
      bonusAgg.set(d.kind, (bonusAgg.get(d.kind) || 0) + d.amount);
    }
  }

  const cropLines = [...cropAgg.values()].map(
    (e) => `${e.def.emoji} **${e.def.name}** ×${e.count}（+${e.coins.toLocaleString()} 幣）`,
  );
  if (totalWorldBonus > 0) cropLines.push(`-# 含世界事件額外產出 +${totalWorldBonus} 個`);
  const bonusLines: string[] = [];
  if (bonusAgg.get("fragment")) bonusLines.push(`✨ 傳說碎片 ×${bonusAgg.get("fragment")}`);
  if (bonusAgg.get("rare_bait")) bonusLines.push(`✨ 稀有魚餌 ×${bonusAgg.get("rare_bait")}`);

  const last = results[results.length - 1];
  const body = [
    `🌾 收成 **${results.length}** 塊地`,
    ...cropLines,
    `💰 總收益：**+${totalCoins.toLocaleString()} 幣**`,
    xpGained > 0 ? `⭐ 經驗值：**+${xpGained}**` : null,
    trapCoins > 0 ? `🪤 陷阱擋下怪物：**+${trapCoins.toLocaleString()} 幣**` : null,
    ...bonusLines,
    bagFull
      ? `-# 🥬 菜籃中途滿了（${bagFull.used}/${bagFull.cap}），剩下的地塊還沒收，賣菜後再收一次`
      : bagStatusLine({
          label: "菜籃",
          used: last?.veggieBagUsed ?? 0,
          cap: last?.veggieBagCap ?? 0,
          enforceAt: farming.bagLimitEnforceAt,
          sellHint: "到 `/背包` →「🌾 農場」賣菜",
        }) || null,
  ].filter(Boolean).join("\n");

  return buildSuccessContainer("🌟 一鍵收成完成", body, userId);
}
