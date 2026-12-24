// /鎮 的首頁面板。最上方永遠是行動力與「現在建議做的一件事」。
import { ContainerBuilder, ActionRowBuilder, ButtonBuilder, ButtonStyle } from "discord.js";
import { town } from "../../config";
import { TOWN_COLOR, text, divider, relTime } from "./uiCommon";
import type { ApStatus } from "./apService";
import { sortieId } from "./sortie/sortieView";
import { commissionId } from "./commission/commissionView";
import { caravanId } from "./caravan/caravanView";

export const TOWN_PREFIX = "town_";
export const townId = (ownerId: string, action: string) => `${TOWN_PREFIX}${ownerId}_${action}`;

function apLines(status: ApStatus): string {
  const trips = Math.floor(status.ap / town.actionPoints.tripCost);
  const lines = [`⚡ 行動力 **${status.ap}** / ${status.cap}　（可出勤 ${trips} 趟）`];
  if (status.nextRegenAt && status.fullAt) {
    lines.push(`-# 下一點 ${relTime(status.nextRegenAt)}　·　回滿 ${relTime(status.fullAt)}`);
  } else {
    lines.push("-# 行動力是滿的，不出勤就浪費了");
  }
  if (status.bonus > 0) {
    const parts = status.bonusParts.map((p) => `${p.label} +${p.value}`).join("・");
    const capped = status.bonusParts.reduce((s, p) => s + p.value, 0) > status.bonus;
    lines.push(`-# 每日額外行動力 +${status.bonus}（${parts}${capped ? "，已達合計上限" : ""}）`);
  }
  if (status.guildCapBonus > 0) lines.push(`-# 公會加成：行動力上限 +${status.guildCapBonus}`);
  return lines.join("\n");
}

export function buildPanel(
  ownerId: string,
  status: ApStatus,
  { notice, hasOpenTrip = false }: { notice?: string; hasOpenTrip?: boolean } = {},
): ContainerBuilder {
  const container = new ContainerBuilder()
    .setAccentColor(TOWN_COLOR)
    .addTextDisplayComponents(text("## 🏘️ 逼逼鎮"));
  if (notice) container.addTextDisplayComponents(text(notice));
  container
    .addSeparatorComponents(divider())
    .addTextDisplayComponents(text(apLines(status)))
    .addActionRowComponents(
      new ActionRowBuilder<ButtonBuilder>().addComponents(
        hasOpenTrip
          ? new ButtonBuilder()
              .setCustomId(sortieId(ownerId, "resume"))
              .setLabel("回到進行中的出勤")
              .setEmoji("🔦")
              .setStyle(ButtonStyle.Success)
          : new ButtonBuilder()
              .setCustomId(sortieId(ownerId, "go"))
              .setLabel(`出勤（${town.actionPoints.tripCost} 行動力）`)
              .setEmoji("🧭")
              .setStyle(ButtonStyle.Primary)
              .setDisabled(status.ap < town.actionPoints.tripCost),
        new ButtonBuilder()
          .setCustomId(commissionId(ownerId, "board", "svc", 0))
          .setLabel("委託版")
          .setEmoji("📋")
          .setStyle(ButtonStyle.Secondary),
        new ButtonBuilder()
          .setCustomId(caravanId(ownerId, "list"))
          .setLabel("商隊")
          .setEmoji("🐪")
          .setStyle(ButtonStyle.Secondary),
        new ButtonBuilder()
          .setCustomId(`townrole_${ownerId}_view`)
          .setLabel("身分")
          .setEmoji("🎭")
          .setStyle(ButtonStyle.Secondary),
      ),
    );

  if (status.supplyCount > 0) {
    const restore = town.actionPoints.supply.restore;
    const usable =
      status.supplyUsedToday < status.supplyDailyLimit && status.ap + restore <= status.cap;
    container
      .addSeparatorComponents(divider())
      .addTextDisplayComponents(
        text(
          `🍱 行動力補給 ×${status.supplyCount}　（今天用了 ${status.supplyUsedToday}/${status.supplyDailyLimit}）`,
        ),
      )
      .addActionRowComponents(
        new ActionRowBuilder<ButtonBuilder>().addComponents(
          new ButtonBuilder()
            .setCustomId(townId(ownerId, "supply"))
            .setLabel(`用一個補給（+${restore} 行動力）`)
            .setStyle(ButtonStyle.Secondary)
            .setDisabled(!usable),
        ),
      );
  }
  return container;
}
