// /鎮 面板的按鈕。customId = town_<ownerId>_<action>
import { MessageFlags } from "discord.js";
import type { ButtonInteraction, Client } from "discord.js";

import { canUseTown } from "../../features/town/access";
import * as apService from "../../features/town/apService";
import { buildPanel, TOWN_PREFIX } from "../../features/town/panelView";
import { unlocks } from "../../features/town/unlocks";
import { openTrip } from "../../features/town/sortie/sortieService";
import { hasRecruiting } from "../../features/town/expedition/expeditionService";
import { errorContainer, notOpenContainer, v2, v2Ephemeral } from "../../features/town/uiCommon";
import { consume } from "../../utils/rateLimiter";
import { deferUpdateSafe } from "../../utils/safeAck";
import { errStack } from "../../utils/errorInfo";
import logger = require("../../utils/logger");

const SUPPLY_NOTICE = {
  none: "❌ 手上沒有行動力補給。",
  daily_limit: "❌ 今天的補給次數用完了，明天再來。",
  nearly_full: "❌ 行動力快滿了，現在用會浪費。",
  busy: "⏳ 剛剛同時有別的操作，請再按一次。",
} as const;

async function handleTownButton(client: Client, interaction: ButtonInteraction) {
  if (!interaction.isButton()) return;
  if (!interaction.customId.startsWith(TOWN_PREFIX)) return;

  const [ownerId, action] = interaction.customId.slice(TOWN_PREFIX.length).split("_");
  if (interaction.user.id !== ownerId) {
    return interaction.reply(
      v2Ephemeral(errorContainer("這不是你的面板", "只有開這個面板的人能按。", "打 /鎮 開自己的。")),
    );
  }
  if (!canUseTown(interaction.user.id)) return interaction.reply(v2Ephemeral(notOpenContainer()));

  const rl = consume(interaction.user.id, "btn:town", { windowMs: 1000, max: 1 });
  if (!rl.allowed) {
    return interaction.reply({ content: "⏳ 點太快了，等一下再按。", flags: MessageFlags.Ephemeral });
  }
  if (!(await deferUpdateSafe(interaction))) return;

  try {
    const actor = {
      userId: interaction.user.id,
      guildId: interaction.guildId as string,
      member: interaction.member,
    };
    let notice: string | undefined;
    if (action === "supply") {
      const result = await apService.useSupply(client, actor);
      notice = result.ok ? `🍱 補給下肚，行動力 +${result.restored}。` : SUPPLY_NOTICE[result.reason];
    }
    const status = await apService.getStatus(client, actor);
    const hasOpenTrip = !!(await openTrip(client, actor));
    const unlock = await unlocks(client, actor.userId, actor.guildId);
      const recruiting = unlock.expedition && (await hasRecruiting(client, actor.guildId, actor.userId));
    await interaction.editReply(v2(buildPanel(ownerId, status, { notice, hasOpenTrip, recruiting, unlock })));
  } catch (error) {
    logger.error(`handleTownButton:\n${error}\n${errStack(error)}`);
    await interaction
      .followUp(v2Ephemeral(errorContainer("操作失敗", "剛剛那一步出錯了。", "請重新打 /鎮。")))
      .catch(() => {});
  }
}

handleTownButton.customIdPrefixes = [TOWN_PREFIX];

export = handleTownButton;
