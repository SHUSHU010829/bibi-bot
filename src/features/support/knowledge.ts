// 客服回答的依據：從實際註冊的指令產生，不另外維護一份指令說明。
import { ApplicationCommandOptionType } from "discord.js";
import type { APIApplicationCommandOption } from "discord.js";

import { support } from "../../config";
import {
  RENAMED,
  isPathAvailable,
  mention,
  visibleCommands,
  type CommandIds,
  type HelpCommand,
} from "../help/commandIndex";
import { isHomeGuild } from "../guildSettings/service";
import { isTownLive } from "../town/access";
import { REPLACED_COMMANDS } from "../town/cutover";

export interface CommandEntry {
  /** 不含斜線的完整路徑，例如「銀行 定存」 */
  path: string;
  description: string;
  params: { name: string; required: boolean; description: string }[];
  /** 只有子指令、本身不能直接執行 */
  isGroup: boolean;
}

export interface Knowledge {
  entries: CommandEntry[];
  byPath: Map<string, CommandEntry>;
  renamed: { oldName: string; target: string }[];
  /** 開鎮後改成導向 /鎮 的舊指令：不推薦，但打了仍會被帶到 /鎮 */
  replaced: string[];
  facts: string[];
  home: boolean;
}

const HELP_ENTRY: CommandEntry = {
  path: "help",
  description: "查看逼逼機器人使用手冊",
  params: [{ name: "指令", required: false, description: "直接跳到特定指令的說明" }],
  isGroup: false,
};

type Node = Pick<HelpCommand, "name" | "description"> & { options?: readonly APIApplicationCommandOption[] };

function collect(node: Node, prefix: string, out: CommandEntry[]) {
  const path = prefix ? `${prefix} ${node.name}` : node.name;
  const options = node.options || [];
  const subs = options.filter(
    (o) =>
      o.type === ApplicationCommandOptionType.Subcommand ||
      o.type === ApplicationCommandOptionType.SubcommandGroup,
  );
  out.push({
    path,
    description: node.description,
    params: options
      .filter((o) => !(subs as readonly APIApplicationCommandOption[]).includes(o))
      .map((o) => ({ name: o.name, required: !!o.required, description: o.description })),
    isGroup: subs.length > 0,
  });
  for (const sub of subs) collect(sub as Node, path, out);
}

/** 開鎮時間到了就要換，所以每次用到才判斷 */
export const supportTopics = () => (isTownLive() ? [...support.town.topics, ...support.topics] : support.topics);
export const supportDocs = () => (isTownLive() ? [...support.town.docs, ...support.docs] : support.docs);

/** 回覆是公開訊息，所以不論誰問都不列管理員與開發者指令。 */
export function buildKnowledge(guildId: string | null): Knowledge {
  const live = isTownLive();
  // 開鎮前 /鎮 還不能用；開鎮後舊指令只會請玩家改用 /鎮
  const hidden = live ? REPLACED_COMMANDS : ["鎮"];
  const commands = visibleCommands({ admin: false, guildId }).filter((c) => !hidden.includes(c.name));
  const names = new Set(commands.map((c) => c.name));
  const entries: CommandEntry[] = [HELP_ENTRY];
  for (const command of commands) collect(command, "", entries);
  const home = isHomeGuild(guildId);
  return {
    entries,
    home,
    replaced: live && names.has("鎮") ? REPLACED_COMMANDS : [],
    facts: [
      ...support.facts,
      ...(live ? support.town.facts : support.beforeTownFacts),
      ...(home ? support.homeFacts : support.otherGuildFacts),
    ],
    byPath: new Map(entries.map((e) => [e.path, e])),
    renamed: [
      ...Object.entries(RENAMED),
      ...(live ? REPLACED_COMMANDS.map((name) => [name, support.town.replacedBy] as const) : []),
    ]
      .filter(([oldName, target]) => !names.has(oldName) && isPathAvailable(guildId, target))
      .map(([oldName, target]) => ({ oldName, target })),
  };
}

export function mentionPath(ids: CommandIds, entry: CommandEntry) {
  const [name, ...rest] = entry.path.split(" ");
  // 只有子指令的母指令不能點，Discord 會顯示成無效指令
  return entry.isGroup ? `\`/${entry.path}\`` : mention(ids, name, rest.join(" ") || undefined);
}

/** 「銀行 定存 …」→ 最長能對上的指令；打錯子指令時回 null */
export function matchPath(knowledge: Knowledge, raw: string): { entry: CommandEntry; exact: boolean } | null {
  const words = raw.trim().replace(/^\//, "").split(/\s+/);
  for (let n = words.length; n > 0; n--) {
    const entry = knowledge.byPath.get(words.slice(0, n).join(" "));
    if (!entry) continue;
    if (n < words.length && entry.isGroup) return null;
    return { entry, exact: n === words.length };
  }
  return null;
}

/** 最貼近這個指令的說明頁：子指令有專頁就用專頁，否則用母指令那頁 */
export function docFor(path: string) {
  const words = path.split(" ");
  for (let n = words.length; n > 0; n--) {
    const key = words.slice(0, n).join(" ");
    const doc = supportDocs().find((d) => d.commands.includes(key));
    if (doc) return { title: doc.title, url: `${support.docsBaseUrl}${doc.path}` };
  }
  return null;
}
