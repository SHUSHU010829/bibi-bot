import {
  SlashCommandBuilder,
  ActionRowBuilder,
  StringSelectMenuBuilder,
  ButtonBuilder,
  ButtonStyle,
  ApplicationCommandOptionType,
  PermissionFlagsBits,
  ContainerBuilder,
  TextDisplayBuilder,
  SeparatorBuilder,
  SeparatorSpacingSize,
  MessageFlags,
} from "discord.js";

import type {
  AutocompleteInteraction,
  ChatInputCommandInteraction,
} from "discord.js";
import { developersId } from "../../config";
import { isTownLive } from "../../features/town/access";
import type { BibiCommand } from "../../types/command";
import { errStack } from "../../utils/errorInfo";
import { guildCommandIds } from "../../features/guildSettings/commandRegistry";
import {
  GROUPS,
  RENAMED,
  RENAMED_ADMIN,
  buildCommandText,
  isAdminOnly,
  isPathAvailable,
  loadCommandIndex,
  mention,
  subcommandPaths,
  visibleCommands,
  type CommandIds,
  type HelpCommand,
  type Viewer,
} from "../../features/help/commandIndex";
import logger = require("../../utils/logger");

const HOME_COLOR = 0x00ae86;
const CATEGORY_COLOR = 0x5865f2;
const COMMAND_COLOR = 0xfaa61a;
const TIMEOUT_MS = 3 * 60 * 1000;
// 想顯示「隱私權聲明 / 服務條款」連結時，把網址填進來即可（null = 不顯示）
const PRIVACY_URL = null;
const TERMS_URL = null;
const WEBSITE_URL = "https://bibi.shushu.tw/";

// Discord 限制：單則訊息所有 TextDisplay 合計 4000 字、單一選單 25 個選項
const TEXT_LIMIT = 4000;
const SELECT_LIMIT = 25;

// 首頁「新手從這裡開始」
interface Starter { name: string; sub?: string; hint: string }
const OLD_STARTERS: Starter[] = [
  { name: "每日簽到", sub: "簽到", hint: "每天領 XP 和逼幣" },
  { name: "逼幣任務", hint: "看今天做什麼有獎勵" },
  { name: "挖礦", hint: "挖礦石賺第一桶金" },
  { name: "釣魚", hint: "釣魚來賣或下廚" },
  { name: "打工", hint: "穩定收入" },
  { name: "背包", hint: "看看自己有什麼" },
];

const TOWN_STARTERS: Starter[] = [
  { name: "每日簽到", sub: "簽到", hint: "每天領 XP 和逼幣" },
  { name: "鎮", hint: "用行動力出勤，挖礦、釣魚、打工、地下城都在這裡" },
  { name: "背包", hint: "看看自己有什麼" },
];

// 開鎮時間到了就要換，不能在載入時決定
const groupBlurb = (key: string) =>
  key === "adventure" && isTownLive() ? "逼逼鎮（出勤、委託、商隊）、農場、魔王、決鬥" : GROUPS[key].blurb;

function sortedCategories(viewer: Viewer) {
  const { byCategory } = loadCommandIndex(viewer.guildId);
  return Object.keys(GROUPS)
    .filter((key) => viewer.admin || key !== "admin")
    .map((key) => [key, byCategory.get(key) || []] as const)
    .filter(([, cmds]) => cmds.length > 0);
}

function canSeeAdmin(interaction: Pick<ChatInputCommandInteraction | AutocompleteInteraction, "user" | "memberPermissions">) {
  return (
    (developersId as string[]).includes(interaction.user.id) ||
    !!interaction.memberPermissions?.has(PermissionFlagsBits.Administrator)
  );
}

const viewerOf = (interaction: ChatInputCommandInteraction | AutocompleteInteraction): Viewer => ({
  admin: canSeeAdmin(interaction),
  guildId: interaction.guildId,
});

// 分類頁只放一行摘要；參數細節點下方選單看單一指令
function formatSummaryLine(cmd: HelpCommand, ids: CommandIds, withSubs: boolean) {
  const subs = subcommandPaths(cmd);
  const lock = isAdminOnly(cmd) ? " 🔒" : "";
  const desc = cmd.description.replace(/^\[[^\]]*\]\s*/, "");
  if (!subs.length) return `${mention(ids, cmd.name)}${lock}　${desc}`;
  const head = `**/${cmd.name}**${lock}　${desc}`;
  if (!withSubs) return head;
  return `${head}\n-# ${subs.map((s) => mention(ids, cmd.name, s)).join("　")}`;
}

function buildSummaryText(cmds: HelpCommand[], ids: CommandIds, limit: number) {
  const full = cmds.map((c) => formatSummaryLine(c, ids, true)).join("\n");
  if (full.length <= limit) return full;
  return cmds.map((c) => formatSummaryLine(c, ids, false)).join("\n").slice(0, limit);
}

function selectRow(select: StringSelectMenuBuilder) {
  return new ActionRowBuilder<StringSelectMenuBuilder>().addComponents(select);
}

function buildCategorySelect(currentCategory: string | null, viewer: Viewer, disabled: boolean) {
  const options = sortedCategories(viewer).map(([key, cmds]) => {
    const meta = GROUPS[key];
    return {
      label: `${meta.label} (${cmds.length})`,
      description: groupBlurb(key).slice(0, 100),
      value: key,
      emoji: meta.emoji,
      default: key === currentCategory,
    };
  });
  return new StringSelectMenuBuilder()
    .setCustomId("help_category")
    .setPlaceholder("📖 選擇一個分類...")
    .setDisabled(disabled)
    .addOptions(options);
}

function buildCommandSelect(cmds: HelpCommand[], disabled: boolean) {
  return new StringSelectMenuBuilder()
    .setCustomId("help_command")
    .setPlaceholder("🔎 看某個指令的詳細用法...")
    .setDisabled(disabled)
    .addOptions(
      cmds.slice(0, SELECT_LIMIT).map((c) => ({
        label: `/${c.name}`,
        description: c.description.slice(0, 100),
        value: c.name,
      })),
    );
}

function buildHomeButton(disabled: boolean) {
  return new ButtonBuilder()
    .setCustomId("help_home")
    .setLabel("回首頁")
    .setEmoji("🏠")
    .setStyle(ButtonStyle.Secondary)
    .setDisabled(disabled);
}

interface ViewContext {
  ids: CommandIds;
  viewer: Viewer;
  disabled?: boolean;
}

function footerText(ctx: ViewContext, hint: string) {
  return `-# ${ctx.disabled ? "互動已逾時，請重新執行 /help" : hint}`;
}

function buildHomeContainer(ctx: ViewContext) {
  const { viewer } = ctx;
  const categories = sortedCategories(ctx.viewer);
  const names = new Set(loadCommandIndex(viewer.guildId).commands.map((c) => c.name));
  const starters = (isTownLive() ? TOWN_STARTERS : OLD_STARTERS).filter((s) => names.has(s.name))
    .map((s) => `${mention(ctx.ids, s.name, s.sub)}　${s.hint}`)
    .join("\n");

  const container = new ContainerBuilder()
    .setAccentColor(HOME_COLOR)
    .addTextDisplayComponents(
      new TextDisplayBuilder().setContent(
        `# 📖 逼逼機器人 指令教學\n**新手從這裡開始**（點指令就能直接用）\n${starters}`,
      ),
    )
    .addSeparatorComponents(
      new SeparatorBuilder().setSpacing(SeparatorSpacingSize.Large),
    )
    .addTextDisplayComponents(
      new TextDisplayBuilder().setContent(
        categories
          .map(([key]) => `${GROUPS[key].emoji} **${GROUPS[key].label}**\n-# ${groupBlurb(key)}`)
          .join("\n"),
      ),
    )
    .addSeparatorComponents(new SeparatorBuilder())
    .addTextDisplayComponents(
      new TextDisplayBuilder().setContent(
        footerText(ctx, `知道指令名稱？用 /help 指令:<名稱> 直接查 ・ 官網 ${WEBSITE_URL}`),
      ),
    );

  container
    .addActionRowComponents(selectRow(buildCategorySelect(null, ctx.viewer, !!ctx.disabled)));

  return container;
}

function buildCategoryContainer(categoryKey: string, ctx: ViewContext) {
  const cmds = loadCommandIndex(ctx.viewer.guildId).byCategory.get(categoryKey) || [];
  const meta = GROUPS[categoryKey];
  const title = `## ${meta.emoji} ${meta.label}`;
  const footer = footerText(ctx, "點藍色指令直接使用，參數細節看下方選單");

  const container = new ContainerBuilder()
    .setAccentColor(CATEGORY_COLOR)
    .addTextDisplayComponents(new TextDisplayBuilder().setContent(title))
    .addSeparatorComponents(new SeparatorBuilder())
    .addTextDisplayComponents(
      new TextDisplayBuilder().setContent(
        buildSummaryText(cmds, ctx.ids, TEXT_LIMIT - title.length - footer.length),
      ),
    )
    .addSeparatorComponents(new SeparatorBuilder())
    .addTextDisplayComponents(new TextDisplayBuilder().setContent(footer));

  if (cmds.length) {
    container.addActionRowComponents(selectRow(buildCommandSelect(cmds, !!ctx.disabled)));
  }
  container
    .addActionRowComponents(selectRow(buildCategorySelect(categoryKey, ctx.viewer, !!ctx.disabled)))
    .addActionRowComponents(
      new ActionRowBuilder<ButtonBuilder>().addComponents(buildHomeButton(!!ctx.disabled)),
    );

  return container;
}

function buildCommandContainer(cmd: HelpCommand, ids: CommandIds) {
  const meta = GROUPS[cmd.category];
  const lock = isAdminOnly(cmd) ? "  🔒" : "";
  const header = `## /${cmd.name}${lock}\n${cmd.description}\n-# 分類：${meta.emoji} ${meta.label}`;
  const limit = TEXT_LIMIT - header.length;
  let body = buildCommandText(cmd, ids, true);
  if (body.length > limit) body = buildCommandText(cmd, ids, false).slice(0, limit);

  return new ContainerBuilder()
    .setAccentColor(COMMAND_COLOR)
    .addTextDisplayComponents(new TextDisplayBuilder().setContent(header))
    .addSeparatorComponents(new SeparatorBuilder())
    .addTextDisplayComponents(new TextDisplayBuilder().setContent(body));
}

function normalizeQuery(query: string | null | undefined) {
  return (query || "").trim().replace(/^\//, "").toLowerCase();
}

function findCommand(query: string | null | undefined, viewer: Viewer) {
  const commands = visibleCommands(viewer);
  const normalized = normalizeQuery(query);
  if (!normalized) return null;

  // 「food draw」之類的子指令查詢：取第一段當父指令名
  const head = normalized.split(/\s+/)[0];

  return (
    commands.find((c) => c.name.toLowerCase() === normalized) ||
    commands.find((c) => c.name.toLowerCase() === head) ||
    commands.find((c) => c.name.toLowerCase().includes(normalized)) ||
    null
  );
}

function buildAutocompleteEntries(viewer: Viewer) {
  const commands = visibleCommands(viewer);
  const entries: { label: string; value: string }[] = [];
  for (const cmd of commands) {
    entries.push({ label: `/${cmd.name}`, value: cmd.name });
    const opts = cmd.options || [];
    for (const opt of opts) {
      if (opt.type === ApplicationCommandOptionType.Subcommand) {
        entries.push({
          label: `/${cmd.name} ${opt.name}`,
          value: `${cmd.name} ${opt.name}`,
        });
      } else if (opt.type === ApplicationCommandOptionType.SubcommandGroup) {
        for (const inner of opt.options || []) {
          if (inner.type === ApplicationCommandOptionType.Subcommand) {
            entries.push({
              label: `/${cmd.name} ${opt.name} ${inner.name}`,
              value: `${cmd.name} ${opt.name} ${inner.name}`,
            });
          }
        }
      }
    }
  }
  return entries;
}

// 找不到指令時：依名稱與描述比對打分排序，比 charAt(0) 過濾準確很多
function suggestCommands(query: string | null | undefined, viewer: Viewer, limit = 5) {
  const commands = visibleCommands(viewer);
  const normalized = normalizeQuery(query);
  if (!normalized) return [];

  const scored: { cmd: HelpCommand; score: number }[] = [];
  for (const cmd of commands) {
    const name = cmd.name.toLowerCase();
    const desc = (cmd.description || "").toLowerCase();
    let score = 0;
    if (name === normalized) score += 100;
    else if (name.startsWith(normalized)) score += 60;
    else if (name.includes(normalized)) score += 40;
    if (desc.includes(normalized)) score += 15;
    // 字元重疊度（短查詢時當作 fallback）
    if (score === 0) {
      const overlap = [...new Set<string>(normalized)].filter((ch) => name.includes(ch)).length;
      if (overlap > 0) score = overlap;
    }
    if (score > 0) scored.push({ cmd, score });
  }

  scored.sort((a, b) => b.score - a.score || a.cmd.name.length - b.cmd.name.length);
  return scored.slice(0, limit).map((s) => s.cmd);
}

const REPLY_FLAGS = MessageFlags.IsComponentsV2 | MessageFlags.Ephemeral;

const command: BibiCommand = {
  ephemeral: true,
  data: new SlashCommandBuilder()
    .setName("help")
    .setDescription("📚 查看逼逼機器人使用手冊")
    .addStringOption((opt) =>
      opt
        .setName("指令")
        .setDescription("直接跳到特定指令的說明（例如：food draw）")
        .setRequired(false)
        .setAutocomplete(true),
    ),

  autocomplete: async (client, interaction) => {
    try {
      const focused = interaction.options.getFocused(true);
      if (focused.name !== "指令") return interaction.respond([]);

      const q = (focused.value || "").trim().toLowerCase();
      const entries = buildAutocompleteEntries(viewerOf(interaction));
      const filtered = entries.filter((e) =>
        !q ||
        e.value.toLowerCase().includes(q) ||
        e.label.toLowerCase().includes(q),
      );

      // 偏好完全前綴匹配
      filtered.sort((a, b) => {
        const av = a.value.toLowerCase();
        const bv = b.value.toLowerCase();
        const aStarts = av.startsWith(q) ? 0 : 1;
        const bStarts = bv.startsWith(q) ? 0 : 1;
        if (aStarts !== bStarts) return aStarts - bStarts;
        return av.length - bv.length;
      });

      await interaction.respond(
        filtered.slice(0, 25).map((e) => ({ name: e.label, value: e.value })),
      );
    } catch (error) {
      logger.error(`/help autocomplete: ${error}`);
      try {
        await interaction.respond([]);
      } catch {}
    }
  },

  run: async (client, interaction) => {
    try {
      const viewer = viewerOf(interaction);
      const targetName = interaction.options.getString("指令");

      if (targetName) {
        const query = normalizeQuery(targetName);
        // 「菜單 清單」這種帶子指令的舊寫法，用第一段查
        const oldName = query.split(/\s+/)[0];
        const renamed = RENAMED[oldName] || (viewer.admin ? RENAMED_ADMIN[oldName] : undefined);
        // 「抽籤」這類名稱還在的，直接顯示新指令本身
        if (renamed && isPathAvailable(viewer.guildId, renamed) && !visibleCommands(viewer).some((c) => c.name === oldName)) {
          return interaction.reply({
            content: `🔁 \`/${oldName}\` 已併到 \`${renamed}\`。`,
            flags: MessageFlags.Ephemeral,
          });
        }
        const cmd = findCommand(targetName, viewer);
        if (!cmd) {
          const hint = suggestCommands(targetName, viewer)
            .map((c) => `${GROUPS[c.category].emoji} \`/${c.name}\``)
            .join("、");
          return interaction.reply({
            content:
              `❌ 找不到指令 \`/${query}\`。\n` +
              (hint
                ? `你是不是要找：${hint}？`
                : "使用 `/help` 看完整指令清單。"),
            flags: MessageFlags.Ephemeral,
          });
        }
        await interaction.deferReply({ flags: MessageFlags.Ephemeral });
        const ids = await guildCommandIds(interaction.guild);
        return interaction.editReply({
          components: [buildCommandContainer(cmd, ids)],
          flags: REPLY_FLAGS,
        });
      }

      // 瀏覽模式
      await interaction.deferReply({ flags: MessageFlags.Ephemeral });
      const ids = await guildCommandIds(interaction.guild);
      const ctx: ViewContext = { ids, viewer };

      let currentCategory: string | null = null;
      let currentCommand: HelpCommand | null = null;

      const render = (disabled = false) => {
        const view = { ...ctx, disabled };
        if (currentCommand) {
          const detail = buildCommandContainer(currentCommand, ids);
          const siblings = loadCommandIndex(viewer.guildId).byCategory.get(currentCommand.category) || [];
          detail
            .addActionRowComponents(selectRow(buildCommandSelect(siblings, disabled)))
            .addActionRowComponents(
              selectRow(buildCategorySelect(currentCommand.category, viewer, disabled)),
            )
            .addActionRowComponents(
              new ActionRowBuilder<ButtonBuilder>().addComponents(buildHomeButton(disabled)),
            );
          return detail;
        }
        return currentCategory
          ? buildCategoryContainer(currentCategory, view)
          : buildHomeContainer(view);
      };

      const message = await interaction.editReply({
        components: [render()],
        flags: REPLY_FLAGS,
      });

      const collector = message.createMessageComponentCollector({
        time: TIMEOUT_MS,
      });

      collector.on("collect", async (i) => {
        if (i.user.id !== interaction.user.id) {
          return i.reply({
            content: "🚫 只有發起者能操作這個選單！",
            flags: MessageFlags.Ephemeral,
          });
        }

        try {
          await i.deferUpdate();

          if (i.customId === "help_home") {
            currentCategory = null;
            currentCommand = null;
          } else if (i.customId === "help_category" && i.isStringSelectMenu()) {
            currentCategory = i.values[0];
            currentCommand = null;
          } else if (i.customId === "help_command" && i.isStringSelectMenu()) {
            currentCommand = findCommand(i.values[0], viewer);
          }

          await interaction.editReply({
            components: [render()],
            flags: REPLY_FLAGS,
          });
          collector.resetTimer();
        } catch (err) {
          logger.error(`/help 互動處理失敗：${err}`);
        }
      });

      collector.on("end", async () => {
        try {
          // 逾時：用同樣版面但停用控制元件，提示重新呼叫 /help
          await interaction.editReply({
            components: [render(true)],
            flags: REPLY_FLAGS,
          });
        } catch {
          /* 訊息可能已被刪除，忽略 */
        }
      });
    } catch (error) {
      logger.error(
        `/help 指令出錯：\n${error}\n${errStack(error)}`);
      if (!interaction.replied && !interaction.deferred) {
        await interaction.reply({
          content: "❌ 載入幫助手冊時發生錯誤，請稍後再試。",
          flags: MessageFlags.Ephemeral,
        });
      }
    }
  },
};

export = command;
