import { ActionRowBuilder, ButtonBuilder, ButtonStyle, ContainerBuilder } from "discord.js";
import { town } from "../../../config";
import type { ChallengeState } from "../../../types/db/town";
import { TOWN_COLOR, text, divider } from "../uiCommon";

export const CHALLENGE_PREFIX = "townch_";

export function buildChallenge(ownerId: string, state: ChallengeState, notice?: string): ContainerBuilder {
  const { run, used, best } = state;
  const left = town.challenge.weeklyRuns - used;
  const id = (action: string) => `${CHALLENGE_PREFIX}${ownerId}_${action}_${used}_${run?.depth ?? 0}`;
  const home = new ButtonBuilder().setCustomId(`town_${ownerId}_home`).setLabel("回鎮上").setStyle(ButtonStyle.Secondary);
  const body = run
    ? `第 ${used} 趟・深度 ${run.depth}・目前 **${run.score}** 分\n下一步 **+${run.points}** 分，翻車機率 **${Math.round(run.risk * 100)}%**`
    : `不花行動力、不掉耐久，只比本週單趟最高分。\n本週最高 **${best}** 分・還能挑戰 **${left}** 趟`;
  const buttons = run
    ? [
        new ButtonBuilder().setCustomId(id("go")).setLabel("繼續深入").setStyle(ButtonStyle.Danger),
        new ButtonBuilder()
          .setCustomId(id("stop"))
          .setLabel(`收手（${run.score} 分）`)
          .setStyle(ButtonStyle.Success)
          .setDisabled(run.depth === 0),
        home,
      ]
    : [
        new ButtonBuilder()
          .setCustomId(id("start"))
          .setLabel(left > 0 ? "開始一趟" : "本週用完了")
          .setStyle(ButtonStyle.Primary)
          .setDisabled(left <= 0),
        new ButtonBuilder().setCustomId(`townrank_${ownerId}_view`).setLabel("看排行").setStyle(ButtonStyle.Secondary),
        home,
      ];
  return new ContainerBuilder()
    .setAccentColor(TOWN_COLOR)
    .addTextDisplayComponents(text(`## 🧗 挑戰出勤${notice ? `\n${notice}` : ""}`))
    .addSeparatorComponents(divider())
    .addTextDisplayComponents(text(body))
    .addActionRowComponents(new ActionRowBuilder<ButtonBuilder>().addComponents(...buttons));
}
