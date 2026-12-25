import {
  SlashCommandBuilder,
  ContainerBuilder,
  TextDisplayBuilder,
  SectionBuilder,
  SeparatorBuilder,
  SeparatorSpacingSize,
  ButtonBuilder,
  ButtonStyle,
  MessageFlags,
  InteractionContextType,
} from "discord.js";

import { mining } from "../../config";
import { getItemDef } from "../../features/barter/itemCatalog";
import type { WithId } from "mongodb";
import type { MarketplaceMail } from "../../types/db/marketplace";
import type { MiningProfile } from "../../types/db/miningProfile";
import mailbox = require("../../features/marketplace/marketplaceMailbox");
import { getOrCreate, backpackCapacity, backpackUsed } from "../../features/mining/miningProfile";
import type { BibiCommand } from "../../types/command";
import { errStack } from "../../utils/errorInfo";
import logger = require("../../utils/logger");

function sourceLabel(source: string | null | undefined) {
  if (source === "marketplace") return "市集";
  if (source === "barter") return "交易所";
  return source || "?";
}

// 礦 / 魚 / 作物的名稱表只走 itemCatalog 那一份（CLAUDE.md UX #9）。
// 信箱的作物型別叫 veggie，itemCatalog 叫 crop，兩邊指的是同一批 farming.crops。
const CATALOG_TYPE: Record<string, string> = { veggie: "crop" };

function itemLabel(mail: Pick<MarketplaceMail, "item_type" | "item_key">) {
  const def = getItemDef(
    CATALOG_TYPE[mail.item_type] || mail.item_type,
    mail.item_key,
  );
  if (def) return `${def.emoji} ${def.name}`;
  const fallbackEmoji =
    mail.item_type === "fish" ? "🐟" : mail.item_type === "veggie" ? "🌾" : "⛏️";
  return `${fallbackEmoji} ${mail.item_key}`;
}

function buildMailboxView(
  mails: WithId<MarketplaceMail>[],
  profile: MiningProfile,
) {
  const cap = backpackCapacity(profile, mining);
  const used = backpackUsed(profile);
  const free = Math.max(0, cap - used);

  if (mails.length === 0) {
    const container = new ContainerBuilder()
      .setAccentColor(0x95a5a6)
      .addTextDisplayComponents(
        new TextDisplayBuilder().setContent(
          `# 📭 信箱\n目前沒有待領取的物品。\n-# 當市集 / 交易所退款時背包剛好滿了，東西會暫存到這裡。`
        )
      );
    return { container };
  }

  const container = new ContainerBuilder()
    .setAccentColor(0xf39c12)
    .addTextDisplayComponents(
      new TextDisplayBuilder().setContent(
        `# 📬 信箱\n共 **${mails.length}** 筆待領取 ・ 背包空間 **${used}/${cap}**（剩 ${free} 格）`
      )
    )
    .addSeparatorComponents(
      new SeparatorBuilder().setSpacing(SeparatorSpacingSize.Small)
    );

  mails.forEach((m, idx) => {
    const createdEpoch = Math.floor(new Date(m.created_at).getTime() / 1000);
    const listingTag = m.listing_id ? `#${m.listing_id} ・ ` : "";
    const text =
      `**${sourceLabel(m.source)}** ・ ${listingTag}<t:${createdEpoch}:R>\n` +
      `${itemLabel(m)} ×${m.qty}`;

    const btn = new ButtonBuilder()
      .setCustomId(`mailbox_claim_${m.user_id}_${m.mail_id}`)
      .setLabel("領取")
      .setEmoji("📥")
      .setStyle(ButtonStyle.Success);

    container.addSectionComponents(
      new SectionBuilder()
        .addTextDisplayComponents(new TextDisplayBuilder().setContent(text))
        .setButtonAccessory(btn)
    );

    if (idx < mails.length - 1) {
      container.addSeparatorComponents(
        new SeparatorBuilder().setSpacing(SeparatorSpacingSize.Small)
      );
    }
  });

  if (free <= 0) {
    container.addSeparatorComponents(
      new SeparatorBuilder().setSpacing(SeparatorSpacingSize.Small)
    );
    container.addTextDisplayComponents(
      new TextDisplayBuilder().setContent(
        `-# 背包已滿，請先 \`/賣礦\` 或 \`/合成\` 騰出空間再來領取。`
      )
    );
  }

  return { container };
}

const command: BibiCommand = {
  subcommandOnly: true,
  ephemeral: true,
  data: new SlashCommandBuilder()
    .setName("信箱")
    .setDescription("查看市集 / 交易所退款時放不下背包的物品 📬")
    .setContexts(InteractionContextType.Guild),

  run: async (client, interaction) => {
    await interaction.deferReply({ flags: MessageFlags.Ephemeral });
    try {
      if (!client.marketplaceMailboxCollection) {
        return interaction.editReply("🔧 信箱系統尚未啟動！");
      }

      const userId = interaction.user.id;
      const guildId = interaction.guildId as string;

      const [mails, profile] = await Promise.all([
        mailbox.listMail(client, userId, guildId),
        getOrCreate(client, userId, guildId),
      ]);

      const { container } = buildMailboxView(mails, profile);
      await interaction.editReply({
        components: [container],
        flags: MessageFlags.IsComponentsV2 | MessageFlags.Ephemeral,
      });
    } catch (error) {
      logger.error(`/信箱:\n${error}\n${errStack(error)}`);
      await interaction.editReply("🔧 查看信箱失敗，請呼叫舒舒！").catch(() => {});
    }
  },
};

export = Object.assign(command, {
  buildMailboxView,
});
