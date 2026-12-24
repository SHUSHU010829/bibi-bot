// 出勤的畫面。面板（選地點、出發前確認）只有自己看得到；出勤卡片是公開訊息。
import {
  ActionRowBuilder,
  ButtonBuilder,
  ButtonStyle,
  ContainerBuilder,
  StringSelectMenuBuilder,
} from "discord.js";
import { fishing, dungeon, town } from "../../../config";
import { COIN_EMOJI } from "../../../constants/coin";
import type { SortieLocation, SortieTripDoc } from "../../../types/db";
import { TOWN_COLOR, ERROR_COLOR, OK_COLOR, text, divider } from "../uiCommon";
import { cfg, segmentBoost } from "./rules";
import { fieldLabel } from "./labels";
import { LOCATIONS, type Settlement } from "./sortieService";

export const SORTIE_PREFIX = "sortie_";
export const sortieId = (ownerId: string, ...parts: string[]) => `${SORTIE_PREFIX}${ownerId}_${parts.join("_")}`;

export interface SpotOption {
  value: string;
  label: string;
  emoji?: string;
  description?: string;
}

const pct = (n: number) => `${Math.round(n * 100)}%`;

export const lowOddsWarning = (winRate: number) =>
  winRate < cfg().dungeon.warnWinRate ? `⚠️ **勝率偏低，很可能打輸，只帶回 ${pct(cfg().failKeepPct)}。**` : null;

const selectRow = (customId: string, placeholder: string, options: SpotOption[]) =>
  new ActionRowBuilder<StringSelectMenuBuilder>().addComponents(
    new StringSelectMenuBuilder().setCustomId(customId).setPlaceholder(placeholder).addOptions(options.slice(0, 25)),
  );

export function buildPicker(
  ownerId: string,
  zones: { hot: SortieLocation; danger: SortieLocation },
): ContainerBuilder {
  const options = (Object.keys(LOCATIONS) as SortieLocation[]).map((key) => ({
    value: key,
    label: LOCATIONS[key].name,
    emoji: LOCATIONS[key].emoji,
    description: [
      LOCATIONS[key].desc,
      zones.hot === key ? "本週熱區" : null,
      zones.danger === key ? "本週危險區" : null,
    ]
      .filter(Boolean)
      .join("・"),
  }));
  return new ContainerBuilder()
    .setAccentColor(TOWN_COLOR)
    .addTextDisplayComponents(
      text(
        `## 🧭 要去哪裡出勤？\n一趟花 **${town.actionPoints.tripCost}** 行動力。第一段沒有風險，之後每段看清楚再決定要不要深入。`,
      ),
    )
    .addActionRowComponents(selectRow(sortieId(ownerId, "loc"), "選一個地點", options));
}

export function buildSpots(ownerId: string, location: SortieLocation, options: SpotOption[], note: string): ContainerBuilder {
  return new ContainerBuilder()
    .setAccentColor(TOWN_COLOR)
    .addTextDisplayComponents(text(`## ${LOCATIONS[location].emoji} ${LOCATIONS[location].name}\n${note}`))
    .addActionRowComponents(selectRow(sortieId(ownerId, "spot", location), "再選一個", options));
}

export function buildConfirm(
  ownerId: string,
  location: SortieLocation,
  option: string,
  lines: string[],
): ContainerBuilder {
  return new ContainerBuilder()
    .setAccentColor(TOWN_COLOR)
    .addTextDisplayComponents(text(`## ${LOCATIONS[location].emoji} 準備出發\n${lines.join("\n")}`))
    .addActionRowComponents(
      new ActionRowBuilder<ButtonBuilder>().addComponents(
        new ButtonBuilder()
          .setCustomId(sortieId(ownerId, "start", location, option))
          .setLabel(`出發（−${town.actionPoints.tripCost} 行動力）`)
          .setStyle(ButtonStyle.Primary),
        new ButtonBuilder().setCustomId(sortieId(ownerId, "go")).setLabel("換地點").setStyle(ButtonStyle.Secondary),
      ),
    );
}

export function spotName(location: SortieLocation, option: string): string {
  if (location === "water") {
    const loc = (fishing.locations as Record<string, { name: string; emoji?: string }>)[option];
    return loc ? `${loc.emoji || "🎣"} ${loc.name}` : "水域";
  }
  if (location === "dungeon") {
    const [themeId, floor] = option.split(":");
    const theme = (dungeon.themes as { id: string; name: string; emoji?: string }[]).find((t) => t.id === themeId);
    return `⚔️ 地城・${theme?.name || "未知"} ${floor}F`;
  }
  return `${LOCATIONS[location].emoji} ${LOCATIONS[location].name}`;
}

function haulLines(trip: SortieTripDoc): string[] {
  const items = Object.entries(trip.haul.items).map(([field, qty]) => `${fieldLabel(field)} ×${qty}`);
  const coins = Object.values(trip.haul.coins).reduce((sum, n) => sum + n, 0);
  if (coins > 0) items.push(`${coins.toLocaleString()} ${COIN_EMOJI}`);
  return items.length ? items : ["（空手）"];
}

function offerText(trip: SortieTripDoc): string {
  const offer = trip.offer!;
  const next = trip.segment + 1;
  const head = `**第 ${next} 段**：再拿 **${offer.portions}** 份${next === 3 ? "，稀有素材只在這段出現" : ""}`;
  if (offer.risk !== null) {
    const risk = cfg().risks[offer.risk];
    return `${head}\n${risk.emoji} ${risk.name}：${pct(risk.chance)} 失敗。失敗只帶回 ${pct(cfg().failKeepPct)}。`;
  }
  const boost = segmentBoost(Number(trip.option.split(":")[1]), next);
  const lines = [
    head,
    `怪物血量與攻擊 +${pct(boost)}　·　三連勝機率 **${pct(offer.winRate ?? 0)}**。打輸只帶回 ${pct(cfg().failKeepPct)}。`,
  ];
  const warning = lowOddsWarning(offer.winRate ?? 0);
  if (warning) lines.push(warning);
  if (offer.bossWinRate !== undefined) {
    lines.push(`👹 也可以改挑戰 mini-BOSS（勝率 **${pct(offer.bossWinRate)}**）`);
  }
  return lines.join("\n");
}

export function buildTripCard(
  ownerId: string,
  trip: SortieTripDoc,
  { canReroll = false, settlement = null }: { canReroll?: boolean; settlement?: Settlement | null } = {},
): ContainerBuilder {
  const failed = trip.outcome === "fail";
  const container = new ContainerBuilder()
    .setAccentColor(failed ? ERROR_COLOR : trip.open ? TOWN_COLOR : OK_COLOR)
    .addTextDisplayComponents(
      text(`## ${spotName(trip.location, trip.option)}\n<@${ownerId}> 的出勤`),
    );
  if (trip.mods.notes.length) {
    container.addTextDisplayComponents(text(`-# ${trip.mods.notes.join("　·　")}`));
  }
  container
    .addSeparatorComponents(divider())
    .addTextDisplayComponents(text(`**第 ${trip.segment} 段**\n${trip.lastReport.join("\n") || "—"}`))
    .addSeparatorComponents(divider());

  if (trip.open && trip.offer) {
    container
      .addTextDisplayComponents(text(`**手上的收穫**\n${haulLines(trip).join("　")}`))
      .addSeparatorComponents(divider())
      .addTextDisplayComponents(text(offerText(trip)));
    const buttons = [
      new ButtonBuilder().setCustomId(sortieId(ownerId, "deeper", trip.trip_id)).setLabel("深入").setEmoji("🔦").setStyle(ButtonStyle.Danger),
      new ButtonBuilder().setCustomId(sortieId(ownerId, "stop", trip.trip_id)).setLabel("收工").setEmoji("🎒").setStyle(ButtonStyle.Success),
    ];
    if (trip.offer.bossWinRate !== undefined) {
      buttons.push(
        new ButtonBuilder().setCustomId(sortieId(ownerId, "boss", trip.trip_id)).setLabel("挑戰 mini-BOSS").setEmoji("👹").setStyle(ButtonStyle.Secondary),
      );
    }
    if (canReroll) {
      buttons.push(
        new ButtonBuilder().setCustomId(sortieId(ownerId, "reroll", trip.trip_id)).setLabel("重擲份量（今天一次）").setEmoji("🔮").setStyle(ButtonStyle.Secondary),
      );
    }
    container.addActionRowComponents(new ActionRowBuilder<ButtonBuilder>().addComponents(...buttons));
    return container;
  }

  if (trip.open) {
    container
      .addTextDisplayComponents(text("⏳ 進行中…\n-# 超過兩分鐘沒反應，按「收工」把手上的收穫帶回來。"))
      .addActionRowComponents(
        new ActionRowBuilder<ButtonBuilder>().addComponents(
          new ButtonBuilder().setCustomId(sortieId(ownerId, "stop", trip.trip_id)).setLabel("收工").setEmoji("🎒").setStyle(ButtonStyle.Secondary),
        ),
      );
    return container;
  }

  const head = failed ? "**撤退！帶回來的東西**" : "**收工！入帳**";
  const lines = [head, haulLines(trip).join("　")];
  if (settlement?.overflowCoins) {
    lines.push(`-# 背包放不下的礦石已折成 ${settlement.overflowCoins.toLocaleString()} ${COIN_EMOJI}`);
  }
  if (trip.haul.xp > 0) lines.push(`-# 經驗 +${trip.haul.xp}`);
  container.addTextDisplayComponents(text(lines.join("\n")));
  if (settlement?.encounter) {
    const e = settlement.encounter;
    container
      .addSeparatorComponents(divider())
      .addTextDisplayComponents(text(`${e.emoji} **${e.name}**\n${e.body}`));
  }
  const buttons = [
    new ButtonBuilder().setCustomId(sortieId(ownerId, "go")).setLabel("再出勤一趟").setEmoji("🧭").setStyle(ButtonStyle.Primary),
  ];
  buttons.push(
    new ButtonBuilder()
      .setCustomId(trip.location === "water" ? `fish_bag_${ownerId}` : `mine_bag_${ownerId}`)
      .setLabel(trip.location === "water" ? "查看魚袋" : "查看背包")
      .setEmoji("🎒")
      .setStyle(ButtonStyle.Secondary),
  );
  if (settlement?.appraisal) {
    buttons.push(
      new ButtonBuilder()
        .setCustomId(`mining_appraise_${ownerId}_${settlement.appraisal.ts}`)
        .setLabel(`找鑑定師賭石（${settlement.appraisal.qty} 顆）`)
        .setEmoji("🔍")
        .setStyle(ButtonStyle.Secondary),
    );
  }
  container.addActionRowComponents(new ActionRowBuilder<ButtonBuilder>().addComponents(...buttons));
  return container;
}
