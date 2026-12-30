import fs = require("fs");
import path = require("path");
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

import loadModule = require("../../utils/loadModule");
import toCommandJSON = require("../../utils/commandData");
import { isModuleFile } from "../../utils/moduleFiles";
import type {
  APIApplicationCommandOption,
  AutocompleteInteraction,
  ChatInputCommandInteraction,
} from "discord.js";
import { developersId } from "../../config";
import { isTownLive } from "../../features/town/access";
import type { BibiCommand } from "../../types/command";
import { errMessage, errStack } from "../../utils/errorInfo";
import { guildCommandIds } from "../../features/guildSettings/commandRegistry";
import { hiddenSubcommands, isCommandEnabled } from "../../features/guildSettings/service";
import logger = require("../../utils/logger");

const HOME_COLOR = 0x00ae86;
const CATEGORY_COLOR = 0x5865f2;
const COMMAND_COLOR = 0xfaa61a;
const TIMEOUT_MS = 3 * 60 * 1000;
const COMMANDS_ROOT = path.join(__dirname, "..");

// 想顯示「隱私權聲明 / 服務條款」連結時，把網址填進來即可（null = 不顯示）
const PRIVACY_URL = null;
const TERMS_URL = null;
const WEBSITE_URL = "https://bibi.shushu.tw/";

// Discord 限制：單則訊息所有 TextDisplay 合計 4000 字、單一選單 25 個選項
const TEXT_LIMIT = 4000;
const SELECT_LIMIT = 25;

// 以玩家「想做什麼」分類。commands 決定歸類與排列順序；沒列到的指令依資料夾歸類。
// 管理員 / 開發者指令一律歸到 admin，只有管理員 / 開發者看得到。
const GROUPS: Record<
  string,
  { label: string; emoji: string; blurb: string; folders: string[]; commands: string[] }
> = {
  adventure: {
    label: "冒險採集",
    emoji: "⛏️",
    blurb: "挖礦、釣魚、打工、農場、地下城、魔王、決鬥",
    folders: ["mining", "fishing", "farm", "boss", "town"],
    commands: ["鎮", "挖礦", "釣魚", "打工", "農場", "地下城", "魔王", "深挖", "烹飪", "決鬥"],
  },
  bag: {
    label: "背包與交易",
    emoji: "🎒",
    blurb: "背包、裝備、合成、賣出、市集、商店、送禮",
    folders: ["shop"],
    commands: ["背包", "狀態", "食物", "裝備", "合成", "賣出", "行情", "市集", "商店", "贈送", "信箱"],
  },
  economy: {
    label: "金錢與銀行",
    emoji: "💰",
    blurb: "銀行、轉帳、每日任務、偷竊與通緝、帳目紀錄",
    folders: ["economy"],
    commands: ["銀行", "逼幣任務", "轉帳", "乞討", "偷竊", "報案", "通緝榜"],
  },
  casino: {
    label: "賭場",
    emoji: "🎰",
    blurb: "各種賭博遊戲與彩券，盈虧自負",
    folders: ["casino"],
    commands: ["賭場", "彩券"],
  },
  stock: {
    label: "股市",
    emoji: "📈",
    blurb: "報價、買賣、持股、配息、走勢",
    folders: ["stock"],
    commands: ["股市"],
  },
  community: {
    label: "公會與活動",
    emoji: "🎉",
    blurb: "公會、世界事件、活動、紅包、預測問答",
    folders: ["guildClub", "worldEvent", "event", "quiz", "roles", "ticket", "festival"],
    commands: ["公會", "世界事件", "紅包", "活動", "兌換所", "問答"],
  },
  profile: {
    label: "個人與設定",
    emoji: "🏅",
    blurb: "簽到、個人檔案、稱號、排行榜、統計、設定",
    folders: ["profile", "level", "leaderboard", "stats"],
    commands: ["每日簽到", "檔案", "稱號", "排行榜", "統計", "邀請", "設定"],
  },
  utility: {
    label: "生活小工具",
    emoji: "🛠️",
    blurb: "提醒、倒數、美食、天氣、抽籤、推薦、遊戲房",
    folders: ["weather", "food", "draw", "ask", "recommendation", "post", "general"],
    commands: ["提醒", "倒數", "遊戲房", "吃什麼", "推薦", "天氣", "抽籤", "分享", "情勒文"],
  },
  admin: {
    label: "管理 / 開發者",
    emoji: "🔧",
    blurb: "僅限管理員與開發者使用的工具",
    folders: [],
    commands: ["管理", "伺服器管理", "dev"],
  },
};

const FALLBACK_GROUP = "utility";

// 併掉的舊指令 -> 現在的用法。老玩家照舊名稱查時指到新位置
const RENAMED: Record<string, string> = {
  抽籤: "/抽籤 籤詩",
  二選一: "/抽籤 二選一",
  我想問: "/抽籤 我想問",
  我的金流紀錄: "/銀行 金流",
  我的稅務紀錄: "/銀行 稅務",
  待收: "/信箱 待收",
  通知設定: "/設定 通知",
  個人設定: "/設定 個人",
  開房: "/遊戲房 開",
  關房: "/遊戲房 關",
  菜單: "/吃什麼（清單按鈕在回覆下方）",
  自首: "/通緝榜（按「自首」）",
  募資活動: "/活動 募資",
  卡號: "/稱號 卡號",
  生成情勒文: "/情勒文 生成",
  新增情勒文: "/情勒文 新增",
  預測: "/問答 預測",
  全台天氣: "/天氣（不填縣市）",
  決鬥紀錄: "/決鬥（邀請與結果下方的「我的戰績」）",
  交易所: "/市集 物物交換",
};

const RENAMED_ADMIN: Record<string, string> = {
  "give-coins": "/管理 給金幣",
  "give-item": "/管理 給道具",
  "economy-dashboard": "/管理 經濟",
  "stock-event": "/管理 股市事件",
  "level-admin": "/管理 等級",
  "title-admin": "/管理 稱號",
  "event-admin": "/伺服器管理 活動",
  ticket: "/伺服器管理 票務",
  "setup-roles": "/伺服器管理 身分組",
  "food-admin": "/伺服器管理 食物",
  "recommendation-admin": "/伺服器管理 推薦",
  spawnboss: "/dev boss spawn",
  clearboss: "/dev boss clear",
  bosshp: "/dev boss hp",
  bossstats: "/dev boss stats",
  lotteryadmin: "/dev lottery",
  "donation-admin": "/dev donation",
  "worldevent-admin": "/dev world",
};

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

const FOLDER_TO_GROUP = (() => {
  const map: Record<string, string> = {};
  for (const [key, meta] of Object.entries(GROUPS)) {
    for (const folder of meta.folders) map[folder] = key;
  }
  return map;
})();

const NAME_TO_GROUP = (() => {
  const map: Record<string, string> = {};
  for (const [key, meta] of Object.entries(GROUPS)) {
    for (const name of meta.commands) map[name] = key;
  }
  return map;
})();

const OPTION_TYPE_LABEL: Record<number, string> = {
  [ApplicationCommandOptionType.Subcommand]: "子指令",
  [ApplicationCommandOptionType.SubcommandGroup]: "子指令群組",
  [ApplicationCommandOptionType.String]: "文字",
  [ApplicationCommandOptionType.Integer]: "整數",
  [ApplicationCommandOptionType.Boolean]: "是/否",
  [ApplicationCommandOptionType.User]: "用戶",
  [ApplicationCommandOptionType.Channel]: "頻道",
  [ApplicationCommandOptionType.Role]: "身份組",
  [ApplicationCommandOptionType.Mentionable]: "可提及對象",
  [ApplicationCommandOptionType.Number]: "數字",
  [ApplicationCommandOptionType.Attachment]: "附件",
};

let cachedIndex: { commands: HelpCommand[]; byCategory: Map<string, HelpCommand[]> } | null = null;

function isAdminOnly(cmd: Pick<HelpCommand, "defaultMemberPermissions" | "userPermissions">) {
  const adminBit = PermissionFlagsBits.Administrator;
  if (cmd.defaultMemberPermissions != null) {
    try {
      const bits = BigInt(cmd.defaultMemberPermissions);
      if ((bits & adminBit) === adminBit) return true;
    } catch {
      /* noop */
    }
  }
  // userPermissions 來源有兩種寫法：權限名稱字串與 PermissionFlagsBits 的 bigint
  return cmd.userPermissions.some(
    (p) => p === "Administrator" || (p as unknown as bigint) === adminBit,
  );
}

function groupForCommand(cmd: Pick<HelpCommand, "name" | "devOnly" | "folder" | "defaultMemberPermissions" | "userPermissions">) {
  if (cmd.devOnly || isAdminOnly(cmd)) return "admin";
  return NAME_TO_GROUP[cmd.name] || FOLDER_TO_GROUP[cmd.folder] || FALLBACK_GROUP;
}

/** /help 自己掃出來的指令索引（只取呈現會用到的欄位） */
interface HelpCommand {
  name: string;
  description: string;
  options: APIApplicationCommandOption[];
  defaultMemberPermissions?: string | null;
  userPermissions: string[];
  devOnly: boolean;
  folder: string;
  category: string;
}

function loadAllCommands() {
  if (cachedIndex) return cachedIndex;

  const folders = fs
    .readdirSync(COMMANDS_ROOT, { withFileTypes: true })
    .filter((d) => d.isDirectory())
    .map((d) => d.name);

  const commands: HelpCommand[] = [];
  for (const folder of folders) {
    const dirPath = path.join(COMMANDS_ROOT, folder);
    const files = fs.readdirSync(dirPath).filter(isModuleFile);
    for (const file of files) {
      try {
        const mod = loadModule(path.join(dirPath, file));
        if (!mod || !mod.data || !mod.data.name) continue;
        if (mod.deleted || mod.subcommandOnly) continue;
        if (mod.data.name === "help") continue;

        // builder 上的 option 沒有 type，要序列化後才分得出子指令
        const json = toCommandJSON(mod.data);
        const base = {
          name: json.name,
          description: json.description || "（無描述）",
          options: json.options || [],
          defaultMemberPermissions: json.default_member_permissions,
          userPermissions: mod.userPermissions || [],
          devOnly: !!mod.devOnly,
          folder,
        };
        commands.push({ ...base, category: groupForCommand(base) });
      } catch (err) {
        logger.warn(
          `/help 無法載入 ${folder}/${file}: ${errMessage(err)}`);
      }
    }
  }

  const rank = (c: HelpCommand) => {
    const i = GROUPS[c.category]?.commands.indexOf(c.name) ?? -1;
    return i === -1 ? Number.MAX_SAFE_INTEGER : i;
  };
  commands.sort((a, b) => rank(a) - rank(b) || a.name.localeCompare(b.name, "zh-Hant"));

  const byCategory = new Map<string, HelpCommand[]>();
  for (const cmd of commands) {
    const bucket = byCategory.get(cmd.category) || [];
    bucket.push(cmd);
    byCategory.set(cmd.category, bucket);
  }

  cachedIndex = { commands, byCategory };
  return cachedIndex;
}

function loadCommandIndex(guildId: string | null) {
  const visible = (cmds: HelpCommand[]) =>
    cmds
      .filter((c) => isCommandEnabled(guildId, c.name))
      .map((c) => {
        const hidden = hiddenSubcommands(guildId, c.name);
        return hidden.length ? { ...c, options: c.options.filter((o) => !hidden.includes(o.name)) } : c;
      });
  const { commands, byCategory } = loadAllCommands();
  return {
    commands: visible(commands),
    byCategory: new Map([...byCategory].map(([key, cmds]) => [key, visible(cmds)] as const)),
  };
}

/** 舊指令搬到的新位置在這個伺服器有沒有開放；path 是 RENAMED 裡的說明文字 */
function isPathAvailable(guildId: string | null, path: string) {
  const [name, sub] = path.replace(/^\//, "").split(/[ （]/);
  return isCommandEnabled(guildId, name) && !(sub && hiddenSubcommands(guildId, name).includes(sub));
}

interface Viewer {
  admin: boolean;
  guildId: string | null;
}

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

type CommandIds = Map<string, string> | null;

function mention(ids: CommandIds, name: string, sub?: string) {
  const full = sub ? `${name} ${sub}` : name;
  const id = ids?.get(name);
  return id ? `</${full}:${id}>` : `\`/${full}\``;
}

function subcommandPaths(cmd: HelpCommand) {
  const paths: string[] = [];
  for (const opt of cmd.options || []) {
    if (opt.type === ApplicationCommandOptionType.Subcommand) {
      paths.push(opt.name);
    } else if (opt.type === ApplicationCommandOptionType.SubcommandGroup) {
      for (const inner of opt.options || []) paths.push(`${opt.name} ${inner.name}`);
    }
  }
  return paths;
}

function formatOptionLine(option: APIApplicationCommandOption, indent = "") {
  const typeLabel = OPTION_TYPE_LABEL[option.type] || "參數";
  const required = option.required ? "必填" : "可選";
  const desc = option.description || "";
  return `${indent}• \`${option.name}\` (${required}, ${typeLabel}) — ${desc}`;
}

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

function buildCommandText(cmd: HelpCommand, ids: CommandIds, withParams: boolean) {
  const opts = cmd.options || [];
  const flat = opts.filter(
    (o) =>
      o.type !== ApplicationCommandOptionType.Subcommand &&
      o.type !== ApplicationCommandOptionType.SubcommandGroup,
  );
  const subs: { path: string; option: APIApplicationCommandOption }[] = [];
  for (const o of opts) {
    if (o.type === ApplicationCommandOptionType.Subcommand) {
      subs.push({ path: o.name, option: o });
    } else if (o.type === ApplicationCommandOptionType.SubcommandGroup) {
      for (const inner of o.options || []) subs.push({ path: `${o.name} ${inner.name}`, option: inner });
    }
  }

  const lines: string[] = [];
  if (!subs.length) lines.push(`▸ ${mention(ids, cmd.name)}`);
  if (withParams) lines.push(...flat.map((o) => formatOptionLine(o, "　")));
  for (const { path: sub, option } of subs) {
    lines.push(`▸ ${mention(ids, cmd.name, sub)}　${option.description || ""}`);
    const params = "options" in option ? option.options || [] : [];
    if (withParams) lines.push(...params.map((o) => formatOptionLine(o as APIApplicationCommandOption, "　")));
  }
  return lines.join("\n");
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

function visibleCommands(viewer: Viewer) {
  const { commands } = loadCommandIndex(viewer.guildId);
  return viewer.admin ? commands : commands.filter((c) => c.category !== "admin");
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
