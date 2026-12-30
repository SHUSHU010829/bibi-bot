import { guildSettings } from "../../config";

export type ChannelKind = "text" | "voice";

export interface ModuleDef {
  key: string;
  emoji: string;
  name: string;
  description: string;
  defaultEnabled: boolean;
  /** 資料是全機器人共用的，只在主伺服器開放 */
  homeOnly?: boolean;
  requires?: string[];
  commands: string[];
  /** events/ 底下、不含副檔名的路徑 */
  handlers: string[];
}

export interface ChannelDef {
  key: string;
  module: string | null;
  name: string;
  description: string;
  type: ChannelKind;
  /** 沒有設定時改發到遊戲公告總頻道 */
  useGeneral?: boolean;
  unsetLabel?: string;
  /** 程式內部的備用位置，不出現在設定頁 */
  hidden?: boolean;
  /** 內容只適合給管理員看 */
  private?: boolean;
  /** 只有主伺服器用得到，其他伺服器的設定頁不顯示 */
  homeOnly?: boolean;
  /** 主伺服器的預設值在 config 裡的位置，由前往後取第一個有值的 */
  homePaths: string[];
}

export interface RoleDef {
  key: string;
  module: string;
  name: string;
  description: string;
  homePaths: string[];
}

export interface CommandChannelDef {
  key: string;
  module: string | null;
  name: string;
}

interface Catalog {
  websiteUrl: string;
  maxCommandChannels: number;
  modules: ModuleDef[];
  channels: ChannelDef[];
  roles: RoleDef[];
  commandChannels: CommandChannelDef[];
  alwaysOnCommands: string[];
  homeOnlySubcommands: Record<string, string[] | undefined>;
  alwaysOnHandlers: string[];
}

export const catalog = guildSettings as unknown as Catalog;

const byKey = <T extends { key: string }>(list: T[]) =>
  new Map(list.map((item) => [item.key, item]));

export const modulesByKey = byKey(catalog.modules);
export const channelsByKey = byKey(catalog.channels);
export const rolesByKey = byKey(catalog.roles);
export const commandChannelsByKey = byKey(catalog.commandChannels);

const moduleOfCommand = new Map(
  catalog.modules.flatMap((m) => m.commands.map((name) => [name, m] as const)),
);
const moduleOfHandler = new Map(
  catalog.modules.flatMap((m) => m.handlers.map((file) => [file, m] as const)),
);

export const commandModule = (name: string) => moduleOfCommand.get(name) ?? null;

/** handler 檔案的完整路徑 -> 所屬模組；不屬於任何模組（一律執行）回 null */
export function handlerModule(file: string): ModuleDef | null {
  const id = file.replace(/\\/g, "/").split("/").slice(-2).join("/").replace(/\.[^.]+$/, "");
  return moduleOfHandler.get(id) ?? null;
}
