// /排行榜 互動：類別下拉選單 + 期間切換按鈕
import "colors";

import {
  parseSelectCustomId,
  parsePeriodCustomId,
  renderLeaderboard,
  SELECT_PREFIX,
  PERIOD_PREFIX
} from "../../features/leaderboard/render";
import logger = require("../../utils/logger");
import { trackError } from "../../utils/errorTracker";
import { deferUpdateSafe } from "../../utils/safeAck";
import { errMessage, errStack } from "../../utils/errorInfo";
import type { ButtonInteraction, Client, StringSelectMenuInteraction } from "discord.js";


// 這支 handler 同時吃多種互動；isBtn / isSelect 之類的旗標在函式開頭就算好，
// TS 沒辦法在使用處跟著窄化，所以 values / fields / showModal 維持 as 轉型。
async function handleLeaderboard(client: Client, interaction: ButtonInteraction | StringSelectMenuInteraction) {
  const cid = interaction.customId;
  if (!cid) return;

  let categoryKey: string | undefined;
  let period: string | undefined;

  if (interaction.isStringSelectMenu?.() && cid.startsWith(SELECT_PREFIX)) {
    const parsed = parseSelectCustomId(cid);
    if (!parsed) return;
    categoryKey = (interaction as StringSelectMenuInteraction).values?.[0];
    period = parsed.period;
  } else if (interaction.isButton?.() && cid.startsWith(PERIOD_PREFIX)) {
    const parsed = parsePeriodCustomId(cid);
    if (!parsed) return;
    categoryKey = parsed.categoryKey;
    period = parsed.period;
  } else {
    return;
  }

  if (!(await deferUpdateSafe(interaction))) return;

  try {
    const payload = await renderLeaderboard(client, {
      categoryKey,
      period,
      interaction,
    });
    await interaction.editReply(payload);
  } catch (error) {
    logger.error(
      {
        source: "leaderboard-interaction",
        customId: cid,
        err: errMessage(error),
        stack: errStack(error),
      },
      "切換排行榜失敗"
    );
    trackError("leaderboard-interaction", error, { customId: cid });
    await interaction
      .editReply({ content: "🔧 切換排行榜失敗，請重試或重新呼叫 `/排行榜`" })
      .catch(() => {});
  }
}

// 派發表用：這支 handler 認的 customId 前綴（見 handlers/interactionRouter.ts）。
// 跟上面 gate 的判斷是同一組，改 gate 一定要一起改這裡；漏了的話
// handlers/interactionRouter.coverage.test.ts 會因為「沒有人接這個 customId」而失敗。
const customIdPrefixes = [SELECT_PREFIX, PERIOD_PREFIX] as const;

export = Object.assign(handleLeaderboard, { customIdPrefixes });
