// /檔案 分頁切換按鈕：只允許原呼叫者點擊，更新訊息切到該分頁。
import "colors";
import { MessageFlags } from "discord.js";

import {
  parseCustomId,
  CUSTOM_ID_PREFIX,
  renderTab
} from "../../features/profile/render";
import logger = require("../../utils/logger");
import { trackError } from "../../utils/errorTracker";
import { errCode, errMessage, errStack } from "../../utils/errorInfo";
import type { ButtonInteraction, Client } from "discord.js";

async function handleProfileTab(client: Client, interaction: ButtonInteraction) {
  if (!interaction.isButton?.()) return;
  const cid = interaction.customId;
  if (!cid || !cid.startsWith(CUSTOM_ID_PREFIX)) return;

  const parsed = parseCustomId(cid);
  if (!parsed) return;

  const { tabKey, ownerUid } = parsed;

  // 不是本人按的就提示一下，不換頁
  if (interaction.user.id !== ownerUid) {
    return interaction
      .reply({
        content: "🔒 這不是你的個人檔案。你可以自己用 `/檔案` 看自己的喔～",
        flags: MessageFlags.Ephemeral,
      })
      .catch(() => {});
  }

  try {
    await interaction.deferUpdate();
  } catch (err) {
    if (errCode(err) === 10062) return; // 互動已逾期
    throw err;
  }

  try {
    const member = interaction.member;
    const payload = await renderTab(client, {
      tabKey,
      target: interaction.user,
      member,
      guildId: interaction.guildId as string,
    });

    await interaction.editReply(payload);
  } catch (error) {
    logger.error(
      {
        source: "profile-tab",
        customId: cid,
        err: errMessage(error),
        stack: errStack(error),
      },
      "切換 /檔案 分頁失敗"
    );
    trackError("profile-tab", error, { customId: cid });
    await interaction
      .editReply({
        content: "🔧 切換分頁失敗，請重試或重新呼叫 `/檔案`",
        components: [],
        files: [],
      })
      .catch(() => {});
  }
}

// 派發表用：這支 handler 認的 customId 前綴（見 handlers/interactionRouter.ts）。
// 跟上面 gate 的判斷是同一組，改 gate 一定要一起改這裡；漏了的話
// handlers/interactionRouter.coverage.test.ts 會因為「沒有人接這個 customId」而失敗。
const customIdPrefixes = [CUSTOM_ID_PREFIX] as const;

export = Object.assign(handleProfileTab, { customIdPrefixes });
