// 把幾支指令收在同一個母指令底下。子指令檔案維持原樣（標記 subcommandOnly，
// 不單獨註冊），母指令負責組出 subcommand 結構，並把呼叫轉回原本的 run()。
import {
  ApplicationCommandOptionType,
  InteractionContextType,
  PermissionFlagsBits,
} from "discord.js";
import type {
  APIApplicationCommandOption,
  AutocompleteInteraction,
  ChatInputCommandInteraction,
  RESTPostAPIChatInputApplicationCommandsJSONBody,
} from "discord.js";
import type { BibiCommand } from "../types/command";
import toCommandJSON = require("./commandData");

interface Leaf {
  name: string;
  command: BibiCommand;
  description?: string;
}

export type MergeEntry =
  // 一支指令：沒有子指令就掛成 subcommand，有子指令就掛成 subcommand group
  | Leaf
  // 子指令原樣掛在母指令下
  | { inline: BibiCommand }
  // 幾支沒有子指令的指令收成一個 subcommand group
  | { name: string; description: string; leaves: Leaf[] };

interface Route {
  command: BibiCommand;
  group: string | null;
  sub: string | null;
}

type Options = APIApplicationCommandOption[];

const { Subcommand, SubcommandGroup } = ApplicationCommandOptionType;

const hasSubcommands = (options: Options) =>
  options.some((o) => o.type === Subcommand || o.type === SubcommandGroup);

const childOptions = (option: APIApplicationCommandOption) =>
  (("options" in option && option.options) || []) as Options;

function subcommand(name: string, description: string, options: Options) {
  return { type: Subcommand, name, description, options } as APIApplicationCommandOption;
}

function group(name: string, description: string, options: Options) {
  return { type: SubcommandGroup, name, description, options } as APIApplicationCommandOption;
}

export function mergeCommands({
  name,
  description,
  entries,
  adminOnly = false,
  devOnly = false,
}: {
  name: string;
  description: string;
  entries: MergeEntry[];
  adminOnly?: boolean;
  devOnly?: boolean;
}): BibiCommand {
  const routes = new Map<string, Route>();
  const options: Options = [];

  const addRoute = (path: [string | null, string], route: Route) => {
    routes.set(`${path[0] ?? ""}|${path[1]}`, route);
  };

  const addLeaf = (parent: string | null, leaf: Leaf, into: Options) => {
    const json = toCommandJSON(leaf.command.data);
    const children = (json.options || []) as Options;
    const desc = leaf.description || json.description;

    if (!hasSubcommands(children)) {
      into.push(subcommand(leaf.name, desc, children));
      addRoute([parent, leaf.name], { command: leaf.command, group: null, sub: null });
      return;
    }

    // Discord 不允許群組裡再放群組，原本的群組攤平成「群組-子指令」
    const flat: Options = [];
    for (const child of children) {
      if (child.type === SubcommandGroup) {
        for (const inner of childOptions(child)) {
          const flatName = `${child.name}-${inner.name}`;
          flat.push(subcommand(flatName, inner.description, childOptions(inner)));
          addRoute([leaf.name, flatName], { command: leaf.command, group: child.name, sub: inner.name });
        }
      } else {
        flat.push(child);
        addRoute([leaf.name, child.name], { command: leaf.command, group: null, sub: child.name });
      }
    }
    into.push(group(leaf.name, desc, flat));
  };

  for (const entry of entries) {
    if ("inline" in entry) {
      const json = toCommandJSON(entry.inline.data);
      for (const child of (json.options || []) as Options) {
        options.push(child);
        if (child.type === SubcommandGroup) {
          for (const inner of childOptions(child)) {
            addRoute([child.name, inner.name], { command: entry.inline, group: child.name, sub: inner.name });
          }
        } else {
          addRoute([null, child.name], { command: entry.inline, group: null, sub: child.name });
        }
      }
    } else if ("leaves" in entry) {
      const inner: Options = [];
      for (const leaf of entry.leaves) addLeaf(entry.name, leaf, inner);
      options.push(group(entry.name, entry.description, inner));
    } else {
      addLeaf(null, entry, options);
    }
  }

  const data: RESTPostAPIChatInputApplicationCommandsJSONBody = {
    name,
    description,
    contexts: [InteractionContextType.Guild],
    options,
    ...(adminOnly || devOnly
      ? { default_member_permissions: String(PermissionFlagsBits.Administrator) }
      : {}),
  };

  const resolve = (interaction: ChatInputCommandInteraction | AutocompleteInteraction) => {
    const sub = interaction.options.getSubcommand();
    const parent = interaction.options.getSubcommandGroup(false);
    return routes.get(`${parent ?? ""}|${sub}`);
  };

  // 讓子指令讀到的子指令名稱跟它獨立存在時一樣
  const restoreSubcommand = (interaction: unknown, route: Route) => {
    const target = interaction as { options: object };
    target.options = Object.create(target.options, {
      getSubcommand: { value: () => route.sub },
      getSubcommandGroup: { value: () => route.group },
    });
  };

  return {
    data,
    devOnly,
    ...(adminOnly || devOnly ? { userPermissions: [PermissionFlagsBits.Administrator] } : {}),

    // 頻道分流與權限檢查要看實際被呼叫的那支指令
    route: (interaction) => resolve(interaction)?.command,

    run: async (client, interaction) => {
      const route = resolve(interaction);
      if (!route) return;
      restoreSubcommand(interaction, route);
      return route.command.run!(client, interaction);
    },

    autocomplete: async (client, interaction) => {
      const route = resolve(interaction);
      if (!route?.command.autocomplete) return interaction.respond([]);
      restoreSubcommand(interaction, route);
      return route.command.autocomplete(client, interaction);
    },
  };
}
