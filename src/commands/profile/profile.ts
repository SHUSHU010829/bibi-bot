import {
  SlashCommandBuilder,
  InteractionContextType,
} from "discord.js";

import { DEFAULT_TAB } from "../../features/profile/tabs";
import { renderTab } from "../../features/profile/render";
import type { BibiCommand } from "../../types/command";
import { errStack } from "../../utils/errorInfo";
import logger = require("../../utils/logger");

// /檔案 是個人資料聚合入口：等級卡、礦工、錢包、賭場紀錄、成就 5 個分頁。
// 持股已獨立成 /股市 持股 子指令。
// 預設公開，可透過「私人」選項改為只有自己看得到。
// 切分頁的按鈕只限呼叫者本人點擊。
const command: BibiCommand = {
  // 允許在一般 / 挖礦 / 股票三個頻道使用
  channelBuckets: ["general", "mining", "stock"],
  data: new SlashCommandBuilder()
    .setName("檔案")
    .setDescription("查看你的個人檔案：等級卡、礦工、錢包、賭場、成就 📇")
    .setContexts(InteractionContextType.Guild)
    .addBooleanOption((opt) =>
      opt
        .setName("私人")
        .setDescription("只有你看得到（預設公開）")
        .setRequired(false)
    ),

  run: async (client, interaction) => {
    const isPrivate = interaction.options.getBoolean("私人") ?? false;
    await interaction.deferReply({ ephemeral: isPrivate });

    // 指令設了 InteractionContextType.Guild，guildId 一定存在
    const guildId = interaction.guildId as string;
    try {
      const target = interaction.user;
      const member = interaction.member;

      const payload = await renderTab(client, {
        tabKey: DEFAULT_TAB,
        target,
        member,
        guildId,
      });

      await interaction.editReply(payload);
    } catch (error) {
      logger.error(`/檔案:\n${error}\n${errStack(error)}`);
      await interaction
        .editReply({ content: "🔧 載入檔案失敗，請呼叫舒舒！" })
        .catch(() => {});
    }
  },
};

export = command;
