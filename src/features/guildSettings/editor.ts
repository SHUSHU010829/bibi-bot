// 設定頁（網站）讀寫設定用：把目錄與目前設定組成畫面需要的樣子，並驗證送回來的內容。
import {
  ChannelType,
  PermissionFlagsBits,
  type Guild,
  type GuildBasedChannel,
  type GuildMember,
} from "discord.js";
import * as config from "../../config";
import type { GuildSettingsDoc } from "../../types/db";
import { catalog, commandChannelsByKey, channelsByKey, modulesByKey, rolesByKey, type ChannelDef } from "./catalog";
import { describeSupportKey } from "../support/apiKey";
import { getSettings, homeChannelId, isHomeGuild, type GuildSettingsInput } from "./service";

const TEXT_TYPES: ChannelType[] = [ChannelType.GuildText, ChannelType.GuildAnnouncement];

const PERMISSION_LABELS: [bigint, string][] = [
  [PermissionFlagsBits.ViewChannel, "檢視頻道"],
  [PermissionFlagsBits.SendMessages, "發送訊息"],
  [PermissionFlagsBits.EmbedLinks, "嵌入連結"],
  [PermissionFlagsBits.AttachFiles, "附加檔案"],
  [PermissionFlagsBits.ManageChannels, "管理頻道"],
  [PermissionFlagsBits.MoveMembers, "移動成員"],
];

const REQUIRED: Record<ChannelDef["type"], bigint> = {
  text:
    PermissionFlagsBits.ViewChannel |
    PermissionFlagsBits.SendMessages |
    PermissionFlagsBits.EmbedLinks |
    PermissionFlagsBits.AttachFiles,
  voice:
    PermissionFlagsBits.ViewChannel | PermissionFlagsBits.ManageChannels | PermissionFlagsBits.MoveMembers,
};

const channelKind = (channel: GuildBasedChannel): ChannelDef["type"] | null => {
  if (TEXT_TYPES.includes(channel.type)) return "text";
  return channel.type === ChannelType.GuildVoice ? "voice" : null;
};

function missingPermissions(guild: Guild, channel: GuildBasedChannel, kind: ChannelDef["type"]): string[] {
  const granted = guild.members.me ? channel.permissionsFor(guild.members.me) : null;
  return PERMISSION_LABELS.filter(([bit]) => (REQUIRED[kind] & bit) !== 0n && !granted?.has(bit)).map(
    ([, label]) => label,
  );
}

const visibleModules = catalog.modules.filter((m) => !m.homeOnly);
const visibleChannels = catalog.channels.filter((c) => !c.hidden);

const canSee = (member: GuildMember, channel: GuildBasedChannel) =>
  channel.permissionsFor(member).has(PermissionFlagsBits.ViewChannel);

/** 沒有另外設定時的說明；主伺服器會寫出目前沿用的頻道。 */
function defaultLabel(guild: Guild, def: ChannelDef): string {
  const inherited = homeChannelId(guild.id, def.key);
  if (inherited) {
    const channel = guild.channels.cache.get(inherited);
    return channel ? `沿用原本的 #${channel.name}` : "沿用原本的頻道（已刪除）";
  }
  return def.useGeneral ? "和遊戲公告總頻道相同" : def.unsetLabel!;
}

/** 選「不使用」的說明；預設就等於不使用時回 null，不重複列。 */
function offLabel(guild: Guild, def: ChannelDef): string | null {
  if (def.useGeneral) return "不發送";
  return homeChannelId(guild.id, def.key) ? def.unsetLabel! : null;
}

export function describeSettings(guild: Guild, member: GuildMember) {
  const saved = getSettings(guild.id);
  const home = isHomeGuild(guild.id);
  const channels = [...guild.channels.cache.values()]
    .filter((c) => channelKind(c) && canSee(member, c))
    .sort(
      (a, b) =>
        (a.parent?.rawPosition ?? -1) - (b.parent?.rawPosition ?? -1) ||
        ("rawPosition" in a && "rawPosition" in b ? a.rawPosition - b.rawPosition : 0),
    )
    .map((c) => {
      const type = channelKind(c)!;
      return {
        id: c.id,
        name: c.name,
        category: c.parent?.name ?? null,
        type,
        missing: missingPermissions(guild, c, type),
      };
    });

  return {
    guild: { id: guild.id, name: guild.name, icon: guild.iconURL({ size: 128 }) },
    updatedAt: saved.updatedAt ?? null,
    modules: visibleModules.map((m) => ({
      key: m.key,
      emoji: m.emoji,
      name: m.name,
      description: m.description,
      requires: m.requires || [],
      // 只反映自己的開關；依賴的功能沒開時由畫面說明，才不會一存檔就把原本的選擇洗掉
      enabled: saved.modules?.[m.key] ?? (home || m.defaultEnabled),
    })),
    channels: visibleChannels.filter((c) => home || !c.homeOnly).map((c) => ({
      key: c.key,
      module: c.module,
      name: c.name,
      description: c.description,
      type: c.type,
      private: !!c.private,
      defaultLabel: defaultLabel(guild, c),
      offLabel: offLabel(guild, c),
      value: saved.channels?.[c.key],
    })),
    roles: catalog.roles.map((r) => ({
      key: r.key,
      module: r.module,
      name: r.name,
      description: r.description,
      hasDefault: home,
      value: saved.roles?.[r.key],
    })),
    commandChannels: catalog.commandChannels.map((c) => ({
      key: c.key,
      module: c.module,
      name: c.name,
      value:
        saved.commandChannels?.[c.key] ??
        (home ? (config.commandChannels as Record<string, string[] | undefined>)[c.key] : undefined) ??
        [],
    })),
    maxCommandChannels: catalog.maxCommandChannels,
    supportKey: describeSupportKey(guild.id),
    options: {
      channels,
      roles: guild.roles.cache
        .filter((r) => !r.managed && r.id !== guild.id)
        .sort((a, b) => b.position - a.position)
        .map((r) => ({ id: r.id, name: r.name })),
    },
  };
}

export type ValidationResult = { ok: true; value: GuildSettingsInput } | { ok: false; error: string };

const isRecord = (v: unknown): v is Record<string, unknown> =>
  typeof v === "object" && v !== null && !Array.isArray(v);

/** 驗證設定頁送來的整份設定。沒帶到的項目＝使用預設。 */
export function validateSettings(guild: Guild, member: GuildMember, body: unknown): ValidationResult {
  const saved: GuildSettingsDoc = getSettings(guild.id);
  const fail = (error: string): ValidationResult => ({ ok: false, error });
  if (!isRecord(body)) return fail("設定格式不正確，請重新整理頁面。");
  const { modules = {}, channels = {}, roles = {}, commandChannels = {} } = body;
  if (![modules, channels, roles, commandChannels].every(isRecord)) {
    return fail("設定格式不正確，請重新整理頁面。");
  }

  const value: GuildSettingsInput = { modules: {}, channels: {}, roles: {}, commandChannels: {} };

  for (const [key, on] of Object.entries(modules as Record<string, unknown>)) {
    const def = modulesByKey.get(key);
    if (!def || def.homeOnly || typeof on !== "boolean") return fail("功能開關的內容不正確，請重新整理頁面。");
    // 和預設相同就不存，之後調整預設值或 config 才會跟著變
    if (on !== (isHomeGuild(guild.id) || def.defaultEnabled)) value.modules[key] = on;
  }

  // 沒有改動的頻道不重新檢查，否則一個頻道被刪掉就會擋住整頁存檔
  const channelError = (id: unknown, label: string, kind: ChannelDef["type"], unchanged: boolean) => {
    if (unchanged) return null;
    const channel = typeof id === "string" ? guild.channels.cache.get(id) : undefined;
    if (!channel || !canSee(member, channel)) return `「${label}」選的頻道不在這個伺服器，請重新選擇。`;
    if (channelKind(channel) !== kind) {
      return `「${label}」要選${kind === "voice" ? "語音" : "文字"}頻道。`;
    }
    return null;
  };

  for (const [key, id] of Object.entries(channels as Record<string, unknown>)) {
    const def = channelsByKey.get(key);
    if (!def || def.hidden || (def.homeOnly && !isHomeGuild(guild.id))) return fail("通知頻道的內容不正確，請重新整理頁面。");
    if (id === null) {
      value.channels[key] = null;
      continue;
    }
    const unchanged = saved.channels?.[key] === id;
    const error = channelError(id, def.name, def.type, unchanged);
    if (error) return fail(error);
    if (!unchanged) {
      const channel = guild.channels.cache.get(id as string)!;
      const missing = missingPermissions(guild, channel, def.type);
      if (missing.length) {
        return fail(`機器人在 #${channel.name} 缺少權限：${missing.join("、")}。請先在 Discord 補上，再儲存一次。`);
      }
    }
    value.channels[key] = id as string;
  }

  for (const [key, id] of Object.entries(roles as Record<string, unknown>)) {
    const def = rolesByKey.get(key);
    if (!def) return fail("身分組的內容不正確，請重新整理頁面。");
    if (id !== null && saved.roles?.[key] !== id) {
      const role = typeof id === "string" ? guild.roles.cache.get(id) : undefined;
      if (!role || role.id === guild.id || role.managed) {
        return fail(`「${def.name}」選的身分組不能使用，請重新選擇。`);
      }
    }
    value.roles[key] = id as string | null;
  }

  const homeBuckets = isHomeGuild(guild.id) ? (config.commandChannels as Record<string, string[]>) : {};
  for (const [key, ids] of Object.entries(commandChannels as Record<string, unknown>)) {
    const def = commandChannelsByKey.get(key);
    if (!def || !Array.isArray(ids)) return fail("指令頻道的內容不正確，請重新整理頁面。");
    const unique: unknown[] = [...new Set(ids)];
    const known = saved.commandChannels?.[key] ?? homeBuckets[key] ?? [];
    const added = unique.filter((id) => !known.includes(id as string));
    if (added.length && unique.length > catalog.maxCommandChannels) {
      return fail(`「${def.name}」最多選 ${catalog.maxCommandChannels} 個頻道，目前選了 ${unique.length} 個。`);
    }
    for (const id of added) {
      const error = channelError(id, def.name, "text", false);
      if (error) return fail(error);
    }
    const defaults = homeBuckets[key] ?? [];
    const same = unique.length === defaults.length && defaults.every((id) => unique.includes(id));
    if (!same) value.commandChannels[key] = unique as string[];
  }

  return { ok: true, value };
}
