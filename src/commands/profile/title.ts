import {
  SlashCommandBuilder,
  InteractionContextType,
  MessageFlags,
} from "discord.js";

import { BADGES, BADGE_BY_ID } from "../../features/leveling/badgeDefinitions";
import type { Badge } from "../../features/leveling/badgeDefinitions";
import { getLevelProgress } from "../../utils/levelMath";
import { getTier } from "../../utils/levelTier";
import gameTitleService = require("../../features/gameTitles/gameTitleService");
import { buildChoices, respondChoices, resolveChoice } from "../../utils/choiceInput";
import { buildChoiceErrorContainer } from "../../utils/choiceErrorContainer";
import type { BibiCommand } from "../../types/command";
import { errStack } from "../../utils/errorInfo";
import logger = require("../../utils/logger");
import type {
  AutocompleteFocusedOption,
  AutocompleteInteraction,
  ChatInputCommandInteraction,
  Client,
} from "discord.js";

// /稱號 = 等級卡上的稱號與展示徽章管理（合併原 /level title + /level displaybadges）
//   - 設定：選一個已解鎖徽章 / 等級 tier / 遊戲稱號當稱號
//   - 展示徽章：自選最多 5 個徽章顯示在等級卡下方
//   - 重置展示：回到預設（依解鎖順序顯示前 5 個）

const TIER_TITLE_VALUE = "__tier_default__";
const GAME_TITLE_PREFIX = "gt:";
const SLOT_NAMES = ["徽章1", "徽章2", "徽章3", "徽章4", "徽章5"];

const command: BibiCommand = {
  subcommandOnly: true,
  ephemeral: true,
  data: new SlashCommandBuilder()
    .setName("稱號")
    .setDescription("管理你等級卡上的稱號與展示徽章 ✨")
    .setContexts(InteractionContextType.Guild)
    .addSubcommand((sub) =>
      sub
        .setName("設定")
        .setDescription("從已解鎖徽章、等級 tier 或遊戲稱號中選一個當稱號")
        .addStringOption((opt) =>
          opt
            .setName("徽章")
            .setDescription("選擇徽章 / 等級稱號 / 遊戲稱號")
            .setRequired(true)
            .setAutocomplete(true)
        )
    )
    .addSubcommand((sub) => {
      sub
        .setName("展示徽章")
        .setDescription("依序選最多 5 個已解鎖徽章，顯示在等級卡下方");
      SLOT_NAMES.forEach((slot, idx) => {
        sub.addStringOption((opt) =>
          opt
            .setName(slot)
            .setDescription(
              idx === 0
                ? "第 1 格徽章（必填）"
                : `第 ${idx + 1} 格徽章（可留空）`
            )
            .setRequired(idx === 0)
            .setAutocomplete(true)
        );
      });
      return sub;
    })
    .addSubcommand((sub) =>
      sub
        .setName("重置展示")
        .setDescription("回到預設（依解鎖順序顯示前 5 個徽章）")
    ),

  autocomplete: async (client, interaction) => {
    const sub = interaction.options.getSubcommand();
    const focused = interaction.options.getFocused(true);

    try {
      if (sub === "設定" && focused.name === "徽章") {
        return autocompleteTitle(client, interaction, focused);
      }
      if (sub === "展示徽章" && SLOT_NAMES.includes(focused.name)) {
        return autocompleteDisplayBadges(client, interaction, focused);
      }
      return interaction.respond([]).catch(() => {});
    } catch (error) {
      logger.error(`/稱號 autocomplete: ${error}`);
      return interaction.respond([]).catch(() => {});
    }
  },

  run: async (client, interaction) => {
    const sub = interaction.options.getSubcommand();
    try {
      if (!client.userLevelsCollection) {
        return interaction.reply({
          content: "🔧 等級系統尚未啟動",
          flags: MessageFlags.Ephemeral,
        });
      }

      if (sub === "設定") return runSetTitle(client, interaction);
      if (sub === "展示徽章") return runSetDisplayBadges(client, interaction);
      if (sub === "重置展示") return runResetDisplayBadges(client, interaction);
    } catch (error) {
      logger.error(`/稱號 ${sub}:\n${error}\n${errStack(error)}`);
      const errText = "🔧 操作失敗，請呼叫舒舒！";
      if (interaction.replied || interaction.deferred) {
        await interaction.editReply({ content: errText }).catch(() => {});
      } else {
        await interaction
          .reply({ content: errText, flags: MessageFlags.Ephemeral })
          .catch(() => {});
      }
    }
  },
};

export = command;

// ───────── 設定稱號（合併原 /level title 設定）─────────

function levelDoc(
  client: Client,
  interaction: ChatInputCommandInteraction | AutocompleteInteraction,
) {
  return client.userLevelsCollection?.findOne({
    userId: interaction.user.id,
    guildId: interaction.guildId as string,
  });
}

type BadgeDef = (typeof BADGES)[number];
type LevelDoc = Awaited<ReturnType<typeof levelDoc>>;

function badgeChoice(b: BadgeDef) {
  return { name: `${b.emoji} ${b.name}`, value: b.id, search: b.id };
}

function gameTitleChoice(id: string) {
  const d = gameTitleService.def(id);
  const category = gameTitleService.categoryLabel(d?.category || "");
  return {
    name: `${category} ・ ${d?.emoji || ""} ${d?.name || id}`.trim(),
    value: `${GAME_TITLE_PREFIX}${id}`,
    search: `${d?.name || ""} ${id} ${category}`,
  };
}

function tierChoice(doc: LevelDoc) {
  const tier = getTier(getLevelProgress(doc?.totalXp || 0).level);
  return {
    name: `${tier.emoji} 等級稱號 ・ ${tier.label}`,
    value: TIER_TITLE_VALUE,
    search: `等級 tier ${tier.key} ${tier.label}`,
  };
}

// ownedOnly：下拉選單只列已解鎖的；解析玩家輸入時要用完整清單，
// 未解鎖的才走得到「你還沒解鎖 XXX」而不是「找不到」。
function badgeChoices(doc: LevelDoc, { ownedOnly }: { ownedOnly: boolean }) {
  const owned = new Set<string>(doc?.badges || []);
  return buildChoices(
    BADGES.filter((b) => !ownedOnly || owned.has(b.id)),
    badgeChoice
  );
}

function titleChoices(doc: LevelDoc, { ownedOnly }: { ownedOnly: boolean }) {
  const unlocked = new Set(doc?.gameTitles || []);
  const gameTitles = gameTitleService
    .order()
    .filter((id) => !ownedOnly || unlocked.has(id))
    .map(gameTitleChoice);
  return buildChoices([tierChoice(doc), ...badgeChoices(doc, { ownedOnly }), ...gameTitles], (o) => o);
}

async function autocompleteTitle(
  client: Client,
  interaction: AutocompleteInteraction,
  focused: AutocompleteFocusedOption,
) {
  const doc = await levelDoc(client, interaction);
  await respondChoices(interaction, titleChoices(doc, { ownedOnly: true }), focused.value);
}

async function runSetTitle(client: Client, interaction: ChatInputCommandInteraction) {
  const levelData = await levelDoc(client, interaction);
  const picked = resolveChoice(
    interaction.options.getString("徽章"),
    titleChoices(levelData, { ownedOnly: false })
  );
  if (!picked.ok) {
    return interaction.reply({
      components: [
        buildChoiceErrorContainer(picked, {
          what: "稱號",
          hint: "-# 下拉選單只會列出你已解鎖的稱號，直接貼上選單那一行也可以。",
        }),
      ],
      flags: MessageFlags.IsComponentsV2 | MessageFlags.Ephemeral,
    });
  }
  const badgeId = picked.value;

  if (badgeId === TIER_TITLE_VALUE) {
    const doc = await client.userLevelsCollection.findOne({
      userId: interaction.user.id,
      guildId: interaction.guildId as string,
    });
    const tier = getTier(getLevelProgress(doc?.totalXp || 0).level);
    await client.userLevelsCollection.updateOne(
      { userId: interaction.user.id, guildId: interaction.guildId as string },
      { $set: { title: null, updatedAt: new Date() } },
      { upsert: true }
    );
    return interaction.reply({
      content: `✅ 稱號已設定為等級 tier **${tier.emoji} ${tier.label}**`,
      flags: MessageFlags.Ephemeral,
    });
  }

  if (typeof badgeId === "string" && badgeId.startsWith(GAME_TITLE_PREFIX)) {
    const titleId = badgeId.slice(GAME_TITLE_PREFIX.length);
    const def = gameTitleService.def(titleId);
    if (!def) {
      return interaction.reply({
        content: "❌ 找不到該稱號",
        flags: MessageFlags.Ephemeral,
      });
    }
    const result = await gameTitleService.setActive(client, {
      userId: interaction.user.id,
      guildId: interaction.guildId as string,
      titleId,
    });
    if (!result.ok) {
      return interaction.reply({
        content:
          result.reason === "locked"
            ? `❌ 你還沒解鎖 **${gameTitleService.label(titleId)}**`
            : "🔧 操作失敗，請稍後再試",
        flags: MessageFlags.Ephemeral,
      });
    }
    return interaction.reply({
      content: `✅ 稱號已設定為 **${gameTitleService.label(titleId)}**`,
      flags: MessageFlags.Ephemeral,
    });
  }

  const badge = BADGE_BY_ID.get(badgeId);
  if (!badge) {
    return interaction.reply({
      content: "❌ 找不到該徽章",
      flags: MessageFlags.Ephemeral,
    });
  }

  const doc = await client.userLevelsCollection.findOne({
    userId: interaction.user.id,
    guildId: interaction.guildId as string,
  });
  if (!doc?.badges?.includes(badgeId)) {
    return interaction.reply({
      content: `❌ 你還沒解鎖 ${badge.emoji} **${badge.name}**`,
      flags: MessageFlags.Ephemeral,
    });
  }

  await client.userLevelsCollection.updateOne(
    { _id: doc._id },
    {
      $set: {
        title: `${badge.emoji} ${badge.name}`,
        updatedAt: new Date(),
      },
    }
  );

  await interaction.reply({
    content: `✅ 稱號已設定為 **${badge.emoji} ${badge.name}**`,
    flags: MessageFlags.Ephemeral,
  });
}

// ───────── 展示徽章（合併原 /level displaybadges 設定 / 重置）─────────

async function autocompleteDisplayBadges(
  client: Client,
  interaction: AutocompleteInteraction,
  focused: AutocompleteFocusedOption,
) {
  const doc = await levelDoc(client, interaction);
  const all = badgeChoices(doc, { ownedOnly: false });

  // 其他格填的可能是貼上的顯示字串，一樣要先還原成 id 才排除得掉
  const alreadyPicked = new Set(
    SLOT_NAMES.filter((n) => n !== focused.name)
      .map((n) => interaction.options.getString(n))
      .filter(Boolean)
      .map((raw) => {
        const resolved = resolveChoice(raw, all);
        return resolved.ok ? resolved.value : null;
      })
      .filter(Boolean)
  );

  const options = badgeChoices(doc, { ownedOnly: true }).filter(
    (o) => !alreadyPicked.has(o.value)
  );
  await respondChoices(interaction, options, focused.value);
}

async function runSetDisplayBadges(client: Client, interaction: ChatInputCommandInteraction) {
  const levelData = await levelDoc(client, interaction);
  const all = badgeChoices(levelData, { ownedOnly: false });
  const picks: string[] = [];
  for (const slot of SLOT_NAMES) {
    const raw = interaction.options.getString(slot);
    if (!raw) continue;
    const picked = resolveChoice(raw, all);
    if (!picked.ok) {
      return interaction.reply({
        components: [
          buildChoiceErrorContainer(picked, {
            what: "徽章",
            hint: "-# 下拉選單只會列出你已解鎖的徽章，直接貼上選單那一行也可以。",
          }),
        ],
        flags: MessageFlags.IsComponentsV2 | MessageFlags.Ephemeral,
      });
    }
    picks.push(picked.value);
  }

  const seen = new Set<string>();
  for (const id of picks) {
    if (seen.has(id)) {
      const b = BADGE_BY_ID.get(id);
      return interaction.reply({
        content: `❌ 重複選到 ${b ? `${b.emoji} **${b.name}**` : `\`${id}\``}，請每格選不同徽章`,
        flags: MessageFlags.Ephemeral,
      });
    }
    seen.add(id);
  }

  const doc = await client.userLevelsCollection.findOne({
    userId: interaction.user.id,
    guildId: interaction.guildId as string,
  });
  const owned = new Set<string>(doc?.badges || []);

  const chosen: Badge[] = [];
  for (const id of picks) {
    const b = BADGE_BY_ID.get(id);
    if (!b) {
      return interaction.reply({
        content: `❌ 找不到徽章 \`${id}\``,
        flags: MessageFlags.Ephemeral,
      });
    }
    if (!owned.has(id)) {
      return interaction.reply({
        content: `❌ 你還沒解鎖 ${b.emoji} **${b.name}**`,
        flags: MessageFlags.Ephemeral,
      });
    }
    chosen.push(b);
  }

  await client.userLevelsCollection.updateOne(
    { userId: interaction.user.id, guildId: interaction.guildId as string },
    { $set: { displayBadges: picks, updatedAt: new Date() } },
    { upsert: true }
  );

  const summary = chosen.map((b) => `${b.emoji} ${b.name}`).join(" ・ ");

  await interaction.reply({
    content: `✅ 已更新展示徽章：${summary}`,
    flags: MessageFlags.Ephemeral,
  });
}

async function runResetDisplayBadges(client: Client, interaction: ChatInputCommandInteraction) {
  await client.userLevelsCollection.updateOne(
    { userId: interaction.user.id, guildId: interaction.guildId as string },
    { $unset: { displayBadges: "" }, $set: { updatedAt: new Date() } }
  );
  return interaction.reply({
    content: "✅ 已回到預設，等級卡會依解鎖順序顯示前 5 個徽章",
    flags: MessageFlags.Ephemeral,
  });
}
