import {
  ContainerBuilder,
  TextDisplayBuilder,
  SeparatorBuilder,
  MessageFlags
} from "discord.js";
import { mining } from "../../config";
import * as mailbox from "../../features/marketplace/marketplaceMailbox";
import { getOrCreate, backpackCapacity, backpackUsed } from "../../features/mining/miningProfile";
// 指令模組用 `export =`，必須整包 require 回來再取用（不能直接解構）。
import mailboxCommand = require("../../commands/economy/mailbox");
const { buildMailboxView } = mailboxCommand;
import { deferReplySafe } from "../../utils/safeAck";
import { errStack } from "../../utils/errorInfo";
import type { ButtonInteraction, Client } from "discord.js";
import logger = require("../../utils/logger");

const CLAIM_PREFIX = "mailbox_claim_";

async function handleMailboxButton(client: Client, interaction: ButtonInteraction) {
  if (!interaction.isButton()) return;
  const cid = interaction.customId || "";
  if (!cid.startsWith(CLAIM_PREFIX)) return;

  try {
    if (!client.marketplaceMailboxCollection) {
      return interaction.reply({
        content: "🔧 信箱系統尚未啟動！",
        flags: MessageFlags.Ephemeral,
      }).catch(() => {});
    }

    const rest = cid.slice(CLAIM_PREFIX.length);
    const sepIdx = rest.indexOf("_");
    if (sepIdx < 0) return;
    const ownerId = rest.slice(0, sepIdx);
    const mailId = rest.slice(sepIdx + 1);

    if (interaction.user.id !== ownerId) {
      return interaction.reply({
        content: "📭 這不是你的信箱！",
        flags: MessageFlags.Ephemeral,
      }).catch(() => {});
    }

    if (!(await deferReplySafe(interaction, { flags: MessageFlags.Ephemeral }))) {
      return;
    }

    const result = await mailbox.claimMail(client, {
      mailId,
      userId: interaction.user.id,
      guildId: interaction.guildId as string,
    });

    if (!result.ok) {
      if (result.reason === "not_found") {
        return interaction.editReply({
          content: "📭 這封信件已經領過或已不存在。",
        });
      }
      if (result.reason === "backpack_full") {
        const oreName =
          mining?.ores?.[result.mail?.item_key as keyof typeof mining.ores]?.name || result.mail?.item_key || "物品";
        const need = result.mail?.qty || 0;
        const container = new ContainerBuilder()
          .setAccentColor(0xe74c3c)
          .addTextDisplayComponents(
            new TextDisplayBuilder().setContent(
              `# ❌ 背包已滿\n無法領取 **${oreName} ×${need}**`
            )
          )
          .addSeparatorComponents(new SeparatorBuilder())
          .addTextDisplayComponents(
            new TextDisplayBuilder().setContent(
              `目前 **${result.used}/${result.cap}**，已無空格。\n` +
                `-# 先用 \`/賣礦\`、\`/合成\` 或 \`/市集 賣礦\` 騰出空間，再回來領。`
            )
          );
        return interaction.editReply({
          components: [container],
          flags: MessageFlags.IsComponentsV2 | MessageFlags.Ephemeral,
        });
      }
      return interaction.editReply({ content: "🔧 領取失敗，請稍後再試。" });
    }

    // 成功：顯示領取結果 + 重新整理過的信箱
    const oreName =
      mining?.ores?.[result.mail?.item_key as keyof typeof mining.ores]?.name || result.mail?.item_key || "物品";
    const partialNote = result.remaining > 0
      ? `\n-# 背包空間不足，剩餘 **${oreName} ×${result.remaining}** 仍在信箱裡。`
      : "";

    const [mails, profile] = await Promise.all([
      mailbox.listMail(client, interaction.user.id, interaction.guildId as string),
      getOrCreate(client, interaction.user.id, interaction.guildId as string),
    ]);
    const cap = backpackCapacity(profile, mining);
    const used = backpackUsed(profile);

    const successContainer = new ContainerBuilder()
      .setAccentColor(0x2ecc71)
      .addTextDisplayComponents(
        new TextDisplayBuilder().setContent(
          `# 📥 已領取 ${oreName} ×${result.claimed}\n` +
            `背包：**${used}/${cap}**${partialNote}`
        )
      );

    const { container: mailboxContainer } = buildMailboxView(mails, profile);

    await interaction.editReply({
      components: [successContainer, mailboxContainer],
      flags: MessageFlags.IsComponentsV2 | MessageFlags.Ephemeral,
    });
  } catch (error) {
    logger.error(`handleMailboxButton:\n${error}\n${errStack(error)}`);
    if (interaction.deferred || interaction.replied) {
      await interaction.editReply({ content: "🔧 領取失敗，請呼叫舒舒！" }).catch(() => {});
    } else {
      await interaction.reply({ content: "🔧 領取失敗，請呼叫舒舒！", flags: MessageFlags.Ephemeral }).catch(() => {});
    }
  }
}

// 派發表用：這支 handler 認的 customId 前綴（見 handlers/interactionRouter.ts）。
// 跟上面 gate 的判斷是同一組，改 gate 一定要一起改這裡；漏了的話
// handlers/interactionRouter.coverage.test.ts 會因為「沒有人接這個 customId」而失敗。
const customIdPrefixes = [CLAIM_PREFIX] as const;

export = Object.assign(handleMailboxButton, { customIdPrefixes });
