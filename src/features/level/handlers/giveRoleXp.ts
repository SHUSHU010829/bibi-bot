import "colors";
import { MessageFlags } from "discord.js";
import type { ChatInputCommandInteraction, Client, Role } from "discord.js";

import grantXp = require("../../leveling/grantXp");

export async function run(
  client: Client,
  interaction: ChatInputCommandInteraction,
): Promise<unknown> {
  await interaction.deferReply({ flags: MessageFlags.Ephemeral });

  try {
    if (!client.userLevelsCollection) {
      return interaction.editReply("🔧 等級系統尚未啟動！");
    }

    // 指令定義裡 role / amount 都是必填，Discord 不會把它們漏掉。
    const role = interaction.options.getRole("role", true) as Role;
    const amount = interaction.options.getInteger("amount", true);
    const includeBots =
      interaction.options.getBoolean("include_bots") ?? false;

    await interaction.guild?.members.fetch().catch(() => null);

    const members = role.members.filter(
      (m) => includeBots || !m.user.bot,
    );

    if (members.size === 0) {
      return interaction.editReply(
        `身分組 ${role.toString()} 目前沒有可加分的成員`,
      );
    }

    await interaction.editReply(
      `⏳ 開始對身分組 ${role.toString()} 的 **${members.size}** 名成員加 **+${amount} XP**...`,
    );

    let success = 0;
    let failed = 0;
    for (const member of members.values()) {
      try {
        const result = await grantXp(client, {
          userId: member.id,
          guildId: interaction.guildId as string,
          username: member.user.username,
          avatarHash: member.user.avatar,
          amount,
          source: "admin",
          counterField: "xpFromAdmin",
          member,
          meta: {
            reason: "role-bulk-grant",
            roleId: role.id,
            roleName: role.name,
            operatorId: interaction.user.id,
          },
        });
        if (result) success += 1;
        else failed += 1;
      } catch (err) {
        failed += 1;
        console.log(
          `[ERROR] giveroleXp grant for ${member.id}: ${err}`.red,
        );
      }
    }

    await interaction.editReply(
      `✅ 已對身分組 ${role.toString()} 加分完成\n` +
        `・成員數：**${members.size}**\n` +
        `・每人加 XP：**+${amount}**\n` +
        `・成功：**${success}** ・失敗：**${failed}**`,
    );
  } catch (error) {
    console.log(
      `[ERROR] /level-admin give-xp:\n${error}\n${(error as Error).stack}`.red,
    );
    await interaction
      .editReply("🔧 加分失敗，看 console")
      .catch(() => {});
  }
}


