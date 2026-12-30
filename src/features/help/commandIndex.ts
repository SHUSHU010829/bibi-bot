// 指令索引：直接掃指令檔產生，/help 與 @機器人 客服共用同一份，指令改了兩邊都會跟著變。
import fs = require("fs");
import path = require("path");
import { ApplicationCommandOptionType, PermissionFlagsBits } from "discord.js";
import type { APIApplicationCommandOption } from "discord.js";

import loadModule = require("../../utils/loadModule");
import toCommandJSON = require("../../utils/commandData");
import { isModuleFile } from "../../utils/moduleFiles";
import { errMessage } from "../../utils/errorInfo";
import { hiddenSubcommands, isCommandEnabled } from "../guildSettings/service";
import logger = require("../../utils/logger");

const COMMANDS_ROOT = path.join(__dirname, "..", "..", "commands");

// 以玩家「想做什麼」分類。commands 決定歸類與排列順序；沒列到的指令依資料夾歸類。
// 管理員 / 開發者指令一律歸到 admin，只有管理員 / 開發者看得到。
export const GROUPS: Record<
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
export const RENAMED: Record<string, string> = {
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

export const RENAMED_ADMIN: Record<string, string> = {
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

export function isAdminOnly(cmd: Pick<HelpCommand, "defaultMemberPermissions" | "userPermissions">) {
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
export interface HelpCommand {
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

export function loadCommandIndex(guildId: string | null) {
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
export function isPathAvailable(guildId: string | null, path: string) {
  const [name, sub] = path.replace(/^\//, "").split(/[ （]/);
  return isCommandEnabled(guildId, name) && !(sub && hiddenSubcommands(guildId, name).includes(sub));
}

export interface Viewer {
  admin: boolean;
  guildId: string | null;
}

export type CommandIds = Map<string, string> | null;

export function mention(ids: CommandIds, name: string, sub?: string) {
  const full = sub ? `${name} ${sub}` : name;
  const id = ids?.get(name);
  return id ? `</${full}:${id}>` : `\`/${full}\``;
}

export function subcommandPaths(cmd: HelpCommand) {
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

export function buildCommandText(cmd: HelpCommand, ids: CommandIds, withParams: boolean) {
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

export function visibleCommands(viewer: Viewer) {
  const { commands } = loadCommandIndex(viewer.guildId);
  return viewer.admin ? commands : commands.filter((c) => c.category !== "admin");
}
