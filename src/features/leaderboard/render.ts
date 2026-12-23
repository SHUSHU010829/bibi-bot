// /排行榜 dispatcher：根據選定類別 + 時間 fetch + 渲染 V2 container，
// 並掛上「類別下拉選單」與「時間區間按鈕」。

import {
  ActionRowBuilder,
  ButtonBuilder,
  ButtonStyle,
  StringSelectMenuBuilder,
  ContainerBuilder,
  TextDisplayBuilder,
  SeparatorBuilder,
  SeparatorSpacingSize,
  MessageFlags,
} from "discord.js";
import type {
  Client,
  Guild,
  RepliableInteraction,
  MessageActionRowComponentBuilder,
} from "discord.js";

import { CATEGORIES, periodLabel, normalize } from "./categories";
import type { LeaderboardCategory } from "./categories";
import type {
  LeaderboardResult,
  LeaderboardRow,
  LeaderboardSectionRow,
} from "./types";
import { plainifyUserMentions } from "../../utils/plainifyUserMentions";
import logger = require("../../utils/logger");

// customId 設計
// - 類別下拉：lb_cat|<currentPeriod>   value = newCategory
// - 期間按鈕：lb_per|<category>|<newPeriod>
export const SELECT_PREFIX = "lb_cat|";
export const PERIOD_PREFIX = "lb_per|";

export function isLeaderboardCustomId(customId: string | null | undefined): boolean {
  return (
    typeof customId === "string" &&
    (customId.startsWith(SELECT_PREFIX) || customId.startsWith(PERIOD_PREFIX))
  );
}

export function parseSelectCustomId(
  customId: string | null | undefined,
): { period: string } | null {
  if (!customId?.startsWith(SELECT_PREFIX)) return null;
  const period = customId.slice(SELECT_PREFIX.length);
  return { period };
}

export function parsePeriodCustomId(
  customId: string | null | undefined,
): { categoryKey: string; period: string } | null {
  if (!customId?.startsWith(PERIOD_PREFIX)) return null;
  const parts = customId.slice(PERIOD_PREFIX.length).split("|");
  if (parts.length !== 2) return null;
  return { categoryKey: parts[0], period: parts[1] };
}

const MEDALS = ["🥇", "🥈", "🥉"];

function plainifyMention(guild: Guild | null, mention: string): string {
  return plainifyUserMentions(guild, mention);
}

function renderRows(rows: LeaderboardRow[], guild: Guild | null): string {
  return rows
    .map((row, idx) => {
      const medal = MEDALS[idx] || `**${idx + 1}.**`;
      return `${medal} ${plainifyMention(guild, row.mention)} ・ ${row.detail}`;
    })
    .join("\n");
}

function buildCategorySelect(
  currentCategoryKey: string,
  currentPeriod: string,
): ActionRowBuilder<MessageActionRowComponentBuilder> {
  const menu = new StringSelectMenuBuilder()
    .setCustomId(`${SELECT_PREFIX}${currentPeriod}`)
    .setPlaceholder("切換排行榜類別")
    .setMinValues(1)
    .setMaxValues(1)
    .addOptions(
      CATEGORIES.map((c) => ({
        label: `${c.emoji} ${c.label}`,
        value: c.key,
        description: c.description,
        default: c.key === currentCategoryKey,
      })),
    );
  return new ActionRowBuilder<MessageActionRowComponentBuilder>().addComponents(
    menu,
  );
}

function buildPeriodRow(
  cat: LeaderboardCategory,
  currentPeriod: string,
): ActionRowBuilder<MessageActionRowComponentBuilder> | null {
  // 只有一個期間（如挖礦／等級）就不畫按鈕列
  if (cat.periods.length <= 1) return null;
  const buttons = cat.periods.map((p) =>
    new ButtonBuilder()
      .setCustomId(`${PERIOD_PREFIX}${cat.key}|${p}`)
      .setLabel(periodLabel(p))
      .setStyle(
        p === currentPeriod ? ButtonStyle.Primary : ButtonStyle.Secondary,
      )
      .setDisabled(p === currentPeriod),
  );
  return new ActionRowBuilder<MessageActionRowComponentBuilder>().addComponents(
    buttons,
  );
}

function buildContainer({
  cat,
  period,
  result,
  guild,
}: {
  cat: LeaderboardCategory;
  period: string;
  result: LeaderboardResult;
  guild: Guild | null;
}): ContainerBuilder {
  const container = new ContainerBuilder()
    .setAccentColor(cat.accent)
    .addTextDisplayComponents(
      new TextDisplayBuilder().setContent(
        `# ${cat.emoji} ${cat.label}排行榜 ・ ${periodLabel(period)}`,
      ),
    )
    .addSeparatorComponents(
      new SeparatorBuilder().setSpacing(SeparatorSpacingSize.Large),
    );

  if (result.disabled) {
    container.addTextDisplayComponents(
      new TextDisplayBuilder().setContent(result.disabled),
    );
  } else if (Array.isArray(result.sections)) {
    // 複合榜（如週報）：逐段標題 + 該段 rows
    result.sections.forEach((section, idx) => {
      if (idx > 0) container.addSeparatorComponents(new SeparatorBuilder());
      const body =
        section.rows && section.rows.length > 0
          ? section.rows
              .map((row: LeaderboardSectionRow, i: number) => {
                const medal = row.medal || MEDALS[i] || `**${i + 1}.**`;
                return `${medal} ${plainifyMention(guild, row.mention)} ・ ${row.detail}`;
              })
              .join("\n")
          : `-# ${section.emptyHint || "目前還沒有資料"}`;
      container.addTextDisplayComponents(
        new TextDisplayBuilder().setContent(`### ${section.title}\n${body}`),
      );
    });
  } else if (!result.rows || result.rows.length === 0) {
    container.addTextDisplayComponents(
      new TextDisplayBuilder().setContent(
        result.emptyHint || "📊 目前還沒有資料",
      ),
    );
  } else {
    const top3 = result.rows.slice(0, 3);
    const rest = result.rows.slice(3);
    container.addTextDisplayComponents(
      new TextDisplayBuilder().setContent(renderRows(top3, guild)),
    );
    if (rest.length > 0) {
      container
        .addSeparatorComponents(new SeparatorBuilder())
        .addTextDisplayComponents(
          new TextDisplayBuilder().setContent(
            rest
              .map((row, i) => {
                const num = i + 3 + 1;
                return `**${num}.** ${plainifyMention(guild, row.mention)} ・ ${row.detail}`;
              })
              .join("\n"),
          ),
        );
    }
  }

  if (result.myRank && result.myDetail) {
    container
      .addSeparatorComponents(new SeparatorBuilder())
      .addTextDisplayComponents(
        new TextDisplayBuilder().setContent(
          `**你的排名**：#${result.myRank} ・ ${result.myDetail}`,
        ),
      );
  }

  if (result.footer) {
    container
      .addSeparatorComponents(new SeparatorBuilder())
      .addTextDisplayComponents(
        new TextDisplayBuilder().setContent(`-# ${result.footer}`),
      );
  }

  return container;
}

export async function renderLeaderboard(
  client: Client,
  {
    categoryKey,
    period,
    interaction,
  }: {
    categoryKey: string | null | undefined;
    period: string | null | undefined;
    interaction: RepliableInteraction;
  },
) {
  const { cat, period: effPeriod } = normalize(categoryKey, period);

  let result: LeaderboardResult;
  try {
    result = await cat.fetch(client, {
      guild: interaction.guild,
      guildId: interaction.guildId as string,
      viewerId: interaction.user.id,
      viewerMember: interaction.member,
      period: effPeriod,
    });
  } catch (error) {
    logger.error(
      `/排行榜 fetch (${cat.key}/${effPeriod}):\n${error}\n${(error as Error).stack}`
        );
    result = { rows: [], disabled: "🔧 排行榜載入失敗，請稍後再試。" };
  }

  const container = buildContainer({
    cat,
    period: effPeriod,
    result,
    guild: interaction.guild,
  });
  const components: (
    | ContainerBuilder
    | ActionRowBuilder<MessageActionRowComponentBuilder>
  )[] = [container];
  components.push(buildCategorySelect(cat.key, effPeriod));
  const periodRow = buildPeriodRow(cat, effPeriod);
  if (periodRow) components.push(periodRow);

  return {
    components,
    flags: MessageFlags.IsComponentsV2 as const,
    allowedMentions: { parse: [] },
  };
}
