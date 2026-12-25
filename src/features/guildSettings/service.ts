// 各伺服器自己的功能開關與通知頻道。
//
// 主伺服器（GUILD_ID）沒有改過的項目沿用 config 的 JSON；其他伺服器沒有設定就是
// 「不發送」，不會退回主伺服器的頻道。
//
// 公告與指令分流每次都要查，所以整份設定放記憶體，開機時載入、儲存時同步更新。
import type { Client } from "discord.js";
import * as config from "../../config";
import type { GuildSettingsDoc } from "../../types/db";
import {
  catalog,
  channelsByKey,
  commandModule,
  modulesByKey,
  rolesByKey,
  type ModuleDef,
} from "./catalog";

const cache = new Map<string, GuildSettingsDoc>();

export async function loadAll(client: Client): Promise<number> {
  const docs = await client.guildSettingsCollection.find({}).toArray();
  cache.clear();
  for (const doc of docs) cache.set(doc.guildId, doc);
  return docs.length;
}

export const getSettings = (guildId: string): GuildSettingsDoc =>
  cache.get(guildId) ?? { guildId };

export const isHomeGuild = (guildId: string | null | undefined): boolean =>
  !!guildId && guildId === config.serverId;

const allowedGuildIds = () => (process.env.MULTI_GUILD_IDS || "").split(",").map((s) => s.trim());

/** 任何伺服器都能邀請使用 */
export const isOpenToAll = (): boolean => allowedGuildIds().includes("all");

/**
 * 這個伺服器有沒有開放使用。MULTI_GUILD_IDS 填 `all` 或逗號分隔的伺服器 ID；
 * 沒填就只服務主伺服器。
 */
export function isServedGuild(guildId: string | null | undefined): boolean {
  if (!guildId) return false;
  return isHomeGuild(guildId) || isOpenToAll() || allowedGuildIds().includes(guildId);
}

function moduleOn(guildId: string, mod: ModuleDef): boolean {
  if (mod.homeOnly) return isHomeGuild(guildId);
  const saved = getSettings(guildId).modules?.[mod.key];
  // 主伺服器原本就全部開著，預設關閉只套用在新加入的伺服器
  if (!(saved ?? (isHomeGuild(guildId) || mod.defaultEnabled))) return false;
  return (mod.requires || []).every((key) => moduleOn(guildId, modulesByKey.get(key)!));
}

export function isModuleEnabled(guildId: string | null | undefined, key: string): boolean {
  // 沒有開放的伺服器維持原本的行為（只有聊天經驗這類被動功能），不套用開關
  if (!guildId || !isServedGuild(guildId)) return true;
  return moduleOn(guildId, modulesByKey.get(key)!);
}

export function isCommandEnabled(guildId: string | null | undefined, name: string): boolean {
  const mod = commandModule(name);
  return !mod || isModuleEnabled(guildId, mod.key);
}

export const hiddenSubcommands = (guildId: string | null | undefined, name: string): string[] =>
  isHomeGuild(guildId) ? [] : catalog.homeOnlySubcommands[name] || [];

function configValue(paths: string[]): string | null {
  for (const path of paths) {
    let value: unknown = config;
    for (const part of path.split(".")) {
      value = (value as Record<string, unknown> | null | undefined)?.[part];
    }
    if (typeof value === "string" && value) return value;
  }
  return null;
}

const pick = <T>(map: Record<string, T> | undefined, key: string): T | undefined =>
  map && Object.hasOwn(map, key) ? map[key] : undefined;

const freeGamesEnvChannel = () =>
  process.env.DISCORD_FREE_GAMES_CHANNEL_ID || process.env.DISCORD_DEALS_CHANNEL_ID || null;

/** 主伺服器在 config 裡原本的頻道；其他伺服器沒有。 */
export const homeChannelId = (guildId: string, key: string): string | null =>
  isHomeGuild(guildId)
    ? ((key === "freeGames" ? freeGamesEnvChannel() : null) ?? configValue(channelsByKey.get(key)!.homePaths))
    : null;

/** 這類公告在這個伺服器要發到哪個頻道；null＝不發送。 */
export function guildChannelId(guildId: string | null | undefined, key: string): string | null {
  const def = channelsByKey.get(key)!;
  if (!guildId || !isServedGuild(guildId)) return null;
  if (def.module && !isModuleEnabled(guildId, def.module)) return null;

  const { channels } = getSettings(guildId);
  const saved = pick(channels, key);
  if (saved !== undefined) return saved;

  return homeChannelId(guildId, key) ?? (def.useGeneral ? (pick(channels, "general") ?? null) : null);
}

export function guildRoleId(guildId: string, key: string): string | null {
  const saved = pick(getSettings(guildId).roles, key);
  if (saved !== undefined) return saved;
  return isHomeGuild(guildId) ? configValue(rolesByKey.get(key)!.homePaths) : null;
}

/** 各頻道桶允許使用指令的頻道；沒有列出的桶不限制。 */
export function guildCommandChannels(guildId: string): Record<string, string[]> {
  const defaults = isHomeGuild(guildId) ? (config.commandChannels as Record<string, string[]>) : {};
  return { ...defaults, ...getSettings(guildId).commandChannels };
}

/** 引導玩家去用某類指令時要連到哪個頻道。 */
export function commandChannelLinkId(guildId: string | null | undefined, bucket: string): string | null {
  if (!guildId) return null;
  return (
    guildCommandChannels(guildId)[bucket]?.[0] ??
    (isHomeGuild(guildId) ? config.normalChannelId : null)
  );
}

/** 開著某個模組的所有伺服器，主伺服器排第一。 */
export function guildIdsWithModule(client: Client, key: string): string[] {
  const ids = [config.serverId, ...client.guilds.cache.keys()].filter(
    (id) => isServedGuild(id) && isModuleEnabled(id, key),
  );
  return [...new Set(ids)];
}

/** 這類公告有設定頻道的所有伺服器。 */
export function channelTargets(client: Client, key: string): { guildId: string; channelId: string }[] {
  const ids = new Set([config.serverId, ...client.guilds.cache.keys()]);
  return [...ids].flatMap((guildId) => {
    const channelId = guildChannelId(guildId, key);
    return channelId ? [{ guildId, channelId }] : [];
  });
}

export type GuildSettingsInput = Required<
  Pick<GuildSettingsDoc, "modules" | "channels" | "roles" | "commandChannels">
>;

export async function saveSettings(
  client: Client,
  guildId: string,
  input: GuildSettingsInput,
  updatedBy: string,
): Promise<GuildSettingsDoc> {
  const now = new Date();
  const next = { ...input, updatedBy, updatedAt: now };
  await client.guildSettingsCollection.updateOne(
    { guildId },
    { $set: next, $setOnInsert: { guildId, createdAt: now } },
    { upsert: true },
  );
  const doc = { guildId, ...next };
  cache.set(guildId, doc);
  return doc;
}
