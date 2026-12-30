// /鎮 的首頁面板。最上方永遠是行動力與「現在建議做的一件事」。
import { ContainerBuilder, ActionRowBuilder, ButtonBuilder, ButtonStyle } from "discord.js";
import { town } from "../../config";
import { TOWN_COLOR, text, divider, relTime } from "./uiCommon";
import type { ApStatus } from "./apService";
import { sortieId } from "./sortie/sortieView";
import { commissionId } from "./commission/commissionView";
import { caravanId } from "./caravan/caravanView";
import { QUEST_PREFIX } from "./quests/questView";
import { CHALLENGE_PREFIX } from "./challenge/challengeView";
import { jobId } from "./jobs/jobView";
import { expeditionId } from "./expedition/expeditionView";
import type { Unlocks } from "./unlocks";
import { comebackId, type ComebackEntry } from "./comeback/comebackView";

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

function featureButtons(ownerId: string, unlock: Unlocks): ButtonBuilder[] {
  const button = (id: string, label: string, emoji: string) =>
    new ButtonBuilder().setCustomId(id).setLabel(label).setEmoji(emoji).setStyle(ButtonStyle.Secondary);
  const buttons = [
    button(`${QUEST_PREFIX}${ownerId}_view`, "任務", "📜"),
    button(commissionId(ownerId, "board", "svc", 0), "委託版", "📋"),
  ];
  // 還沒開放給新手的功能不顯示
  if (unlock.caravan) buttons.push(button(caravanId(ownerId, "list"), "商隊", "🐪"));
  if (unlock.role) buttons.push(button(`townrole_${ownerId}_view`, "身分", "🎭"));
  if (unlock.job && town.jobs.enabled) buttons.push(button(jobId(ownerId, "view"), "職業", "🧰"));
  return buttons;
}

/** 面板最上方的一句建議，跟下面的按鈕對得上 */
function suggestion(status: ApStatus, hasOpenTrip: boolean, recruiting: boolean): string {
  if (hasOpenTrip) return "👉 你有一趟出勤還沒收工，先回去決定要不要深入。";
  if (recruiting && status.ap >= town.actionPoints.tripCost) return "👉 有遠征在等人接棒，或自己出勤一趟。";
  if (status.ap >= town.actionPoints.tripCost) return "👉 行動力夠了，出勤一趟。";
  return "👉 行動力不夠出勤，去挑戰出勤衝排行，或看看任務板和委託版。";
}

export function buildPanel(
  ownerId: string,
  status: ApStatus,
  {
    notice,
    hasOpenTrip = false,
    recruiting = false,
    unlock,
    partners,
    comeback,
  }: { notice?: string; hasOpenTrip?: boolean; recruiting?: boolean; unlock: Unlocks; partners?: string; comeback?: ComebackEntry },
): ContainerBuilder {
  const container = new ContainerBuilder()
    .setAccentColor(TOWN_COLOR)
    .addTextDisplayComponents(text("## 🏘️ 逼逼鎮"));
  if (notice) container.addTextDisplayComponents(text(notice));
  if (partners) container.addTextDisplayComponents(text(partners));
  if (comeback) {
    container
      .addSeparatorComponents(divider())
      .addTextDisplayComponents(text(comeback.text))
      .addActionRowComponents(
        new ActionRowBuilder<ButtonBuilder>().addComponents(
          new ButtonBuilder().setCustomId(comebackId(ownerId, "view")).setLabel(comeback.label).setEmoji("🎒").setStyle(ButtonStyle.Success),
        ),
      );
  }
  container
    .addSeparatorComponents(divider())
    .addTextDisplayComponents(text(`**${suggestion(status, hasOpenTrip, recruiting)}**`))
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
      ),
    )
    .addActionRowComponents(
      new ActionRowBuilder<ButtonBuilder>().addComponents(...featureButtons(ownerId, unlock)),
    )
    .addActionRowComponents(
      new ActionRowBuilder<ButtonBuilder>().addComponents(
        new ButtonBuilder()
          .setCustomId(`${CHALLENGE_PREFIX}${ownerId}_view_0_0`)
          .setLabel("挑戰出勤")
          .setEmoji("🧗")
          .setStyle(ButtonStyle.Secondary),
        new ButtonBuilder().setCustomId(`townrank_${ownerId}_view`).setLabel("排行").setEmoji("🏆").setStyle(ButtonStyle.Secondary),
        ...(unlock.expedition && town.expedition.enabled
          ? [new ButtonBuilder().setCustomId(expeditionId(ownerId, "list")).setLabel("遠征").setEmoji("🗺️").setStyle(ButtonStyle.Secondary)]
          : []),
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
