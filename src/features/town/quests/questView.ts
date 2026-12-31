// 鎮上任務板：上面是今天的鎮民委託，下面是本週目標。
import { ActionRowBuilder, ButtonBuilder, ButtonStyle, ContainerBuilder } from "discord.js";
import { town } from "../../../config";
import { COIN_EMOJI } from "../../../constants/coin";
import { TOWN_COLOR, text, divider } from "../uiCommon";
import { fieldLabel } from "../sortie/labels";
import type { QuestBoard } from "./questService";

export const QUEST_PREFIX = "townquest_";

export function buildQuestBoard(ownerId: string, board: QuestBoard, notice?: string): ContainerBuilder {
  const { request, goals, verdict, claimed } = board;
  const reward = (n: number) => `**${n.toLocaleString()}** ${COIN_EMOJI}`;
  const lines = goals.map(
    (g) => `${g.progress >= g.target ? "✅" : "⬜"} ${g.social ? "🤝 " : ""}${g.name}（${g.progress}/${g.target}）`,
  );
  const social = verdict.needSocial ? `，其中 🤝 至少 ${verdict.needSocial} 個（目前 ${verdict.social}）` : "";
  return new ContainerBuilder()
    .setAccentColor(TOWN_COLOR)
    .addTextDisplayComponents(text(`## 📜 鎮上任務${notice ? `\n${notice}` : ""}`))
    .addSeparatorComponents(divider())
    .addTextDisplayComponents(
      text(
        `**今天的鎮民委託**\n交 ${fieldLabel(request.field)} ×${request.qty}（你有 ${request.have}）　酬勞 ${reward(town.quests.requestReward)}`,
      ),
    )
    .addActionRowComponents(
      new ActionRowBuilder<ButtonBuilder>().addComponents(
        new ButtonBuilder()
          .setCustomId(`${QUEST_PREFIX}${ownerId}_deliver`)
          .setLabel(request.done ? "今天交過了" : "交付")
          .setStyle(ButtonStyle.Primary)
          .setDisabled(request.done || request.have < request.qty),
      ),
    )
    .addSeparatorComponents(divider())
    .addTextDisplayComponents(
      text(
        `**本週目標**　完成 ${town.quests.weeklyNeed} 個領 ${reward(town.quests.weeklyReward)}＋行動力補給 ×${town.quests.weeklySupplies}${social}\n${lines.join("\n")}`,
      ),
    )
    .addActionRowComponents(
      new ActionRowBuilder<ButtonBuilder>().addComponents(
        new ButtonBuilder()
          .setCustomId(`${QUEST_PREFIX}${ownerId}_claim`)
          .setLabel(claimed ? "本週已領" : `領取（${verdict.done}/${town.quests.weeklyNeed}）`)
          .setStyle(ButtonStyle.Success)
          .setDisabled(claimed || !verdict.complete),
        new ButtonBuilder().setCustomId(`town_${ownerId}_home`).setLabel("回鎮上").setStyle(ButtonStyle.Secondary),
      ),
    );
}
