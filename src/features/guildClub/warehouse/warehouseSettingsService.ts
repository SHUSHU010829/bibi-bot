import type { Client } from "discord.js";
import type { UpdateFilter, WithId } from "mongodb";
import { guildWarehouse } from "../../../config";
import * as guildClubService from "../guildClubService";
import type { GuildClub } from "../../../types/db";
import type { WarehouseItemDef, WithdrawCfg } from "./warehouseSettings";

export type SettingKey =
  | "dailyMaxTimes"
  | "feeRate"
  | "tenureHours"
  | "minContribution";

export const SETTING_KEYS: SettingKey[] = [
  "dailyMaxTimes",
  "feeRate",
  "tenureHours",
  "minContribution",
];

interface RangeCfg {
  range: [number, number];
  default: number;
  kind: "int" | "rate";
}

export const cfgRange = (key: string): RangeCfg | undefined => {
  const w = (guildWarehouse?.withdraw || {}) as unknown as WithdrawCfg;
  const map: Record<SettingKey, RangeCfg> = {
    dailyMaxTimes: {
      range: w.dailyMaxTimesRange,
      default: w.dailyMaxTimesDefault,
      kind: "int",
    },
    feeRate: { range: w.feeRateRange, default: w.feeRateDefault, kind: "rate" },
    tenureHours: {
      range: w.tenureHoursRange,
      default: w.tenureHoursDefault,
      kind: "int",
    },
    minContribution: {
      range: w.minContributionRange,
      default: w.minContributionDefault,
      kind: "int",
    },
  };
  return map[key as SettingKey];
};

type ParsedInput =
  | { ok: true; clear: true; value?: undefined }
  | { ok: true; clear?: undefined; value: number }
  | { ok: false; reason: "unknown_key" }
  | { ok: false; reason: "not_number" }
  | { ok: false; reason: "not_integer" }
  | {
      ok: false;
      reason: "out_of_range";
      lo: number;
      hi: number;
      kind: "int" | "rate";
    };

export const parseInput = (
  key: string,
  rawStr: string | null | undefined,
): ParsedInput => {
  const cfg = cfgRange(key);
  if (!cfg) return { ok: false, reason: "unknown_key" };
  const s = (rawStr || "").trim();
  if (!s) return { ok: true, clear: true };
  if (cfg.kind === "rate") {
    let v: number;
    if (s.endsWith("%")) v = parseFloat(s.slice(0, -1)) / 100;
    else v = parseFloat(s);
    if (!Number.isFinite(v)) return { ok: false, reason: "not_number" };
    const [lo, hi] = cfg.range;
    if (v < lo || v > hi)
      return { ok: false, reason: "out_of_range", lo, hi, kind: cfg.kind };
    return { ok: true, value: v };
  }
  const v = parseInt(s, 10);
  if (!Number.isInteger(v)) return { ok: false, reason: "not_integer" };
  const [lo, hi] = cfg.range;
  if (v < lo || v > hi)
    return { ok: false, reason: "out_of_range", lo, hi, kind: cfg.kind };
  return { ok: true, value: v };
};

/** parseInput 的失敗結果，加上是哪個欄位 */
export type SettingError = Exclude<ParsedInput, { ok: true }> & { key: string };

export interface PerTakeMaxError {
  itemId: string;
  reason: "not_integer" | "out_of_range";
  lo?: number;
  hi?: number;
}

type UpdateResult<E> =
  | {
      ok: true;
      club: WithId<GuildClub>;
      applied: Record<string, number | null>;
    }
  | { ok: false; reason: "not_in_club" }
  | { ok: false; reason: "not_manager" }
  | { ok: false; reason: "club_missing" }
  | { ok: false; reason: "validation_failed"; errors: E[] }
  | { ok: false; reason: "no_change" };

export const updateSettings = async (
  client: Client,
  {
    userId,
    guildId,
    inputs,
  }: {
    userId: string;
    guildId: string;
    inputs: Partial<Record<SettingKey, string | undefined>>;
  },
): Promise<UpdateResult<SettingError>> => {
  const m = await guildClubService.getMembership(client, userId, guildId);
  if (!m) return { ok: false, reason: "not_in_club" };
  if (!guildClubService.isManager(m.role))
    return { ok: false, reason: "not_manager" };

  const club = await guildClubService.getClubById(client, m.guild_club_id);
  if (!club) return { ok: false, reason: "club_missing" };

  const set: Record<string, number> = {};
  const unset: Record<string, string> = {};
  const errors: SettingError[] = [];
  const applied: Record<string, number | null> = {};

  for (const key of SETTING_KEYS) {
    const raw = inputs[key];
    if (raw === undefined) continue;
    const parsed = parseInput(key, raw);
    if (!parsed.ok) {
      errors.push({ key, ...parsed });
      continue;
    }
    if (parsed.clear) {
      unset[`warehouse_settings.${key}`] = "";
      applied[key] = null;
    } else {
      set[`warehouse_settings.${key}`] = parsed.value;
      applied[key] = parsed.value;
    }
  }

  if (errors.length > 0)
    return { ok: false, reason: "validation_failed", errors };

  const update: UpdateFilter<GuildClub> = {};
  if (Object.keys(set).length)
    update.$set = { ...set, updated_at: new Date() } as never;
  if (Object.keys(unset).length) update.$unset = unset as never;
  if (Object.keys(update).length === 0) return { ok: false, reason: "no_change" };

  await client.guildsClubCollection.updateOne(
    { guild_club_id: m.guild_club_id, disbanded_at: null },
    update,
  );

  // 重查不到（更新後公會剛好被解散）就退回更新前那份；顯示端只取 club.name，這次更新不會動到名稱。
  const after = await guildClubService.getClubById(client, m.guild_club_id);
  return { ok: true, club: after || club, applied };
};

export const updatePerTakeMax = async (
  client: Client,
  {
    userId,
    guildId,
    inputs,
  }: {
    userId: string;
    guildId: string;
    inputs: Record<string, string | undefined>;
  },
): Promise<UpdateResult<PerTakeMaxError>> => {
  const m = await guildClubService.getMembership(client, userId, guildId);
  if (!m) return { ok: false, reason: "not_in_club" };
  if (!guildClubService.isManager(m.role))
    return { ok: false, reason: "not_manager" };

  const club = await guildClubService.getClubById(client, m.guild_club_id);
  if (!club) return { ok: false, reason: "club_missing" };

  const items = (guildWarehouse?.items || {}) as unknown as Record<
    string,
    WarehouseItemDef
  >;
  const set: Record<string, number> = {};
  const unset: Record<string, string> = {};
  const errors: PerTakeMaxError[] = [];
  const applied: Record<string, number | null> = {};

  for (const [itemId, raw] of Object.entries(inputs || {})) {
    const def = items[itemId];
    if (!def) continue;
    const s = (raw || "").trim();
    if (!s) {
      unset[`warehouse_settings.perTakeMax.${itemId}`] = "";
      applied[itemId] = null;
      continue;
    }
    const v = parseInt(s, 10);
    if (!Number.isInteger(v)) {
      errors.push({ itemId, reason: "not_integer" });
      continue;
    }
    const [lo, hi] = def.perTakeMaxRange;
    if (v < lo || v > hi) {
      errors.push({ itemId, reason: "out_of_range", lo, hi });
      continue;
    }
    set[`warehouse_settings.perTakeMax.${itemId}`] = v;
    applied[itemId] = v;
  }

  if (errors.length > 0)
    return { ok: false, reason: "validation_failed", errors };

  const update: UpdateFilter<GuildClub> = {};
  if (Object.keys(set).length)
    update.$set = { ...set, updated_at: new Date() } as never;
  if (Object.keys(unset).length) update.$unset = unset as never;
  if (Object.keys(update).length === 0) return { ok: false, reason: "no_change" };

  await client.guildsClubCollection.updateOne(
    { guild_club_id: m.guild_club_id, disbanded_at: null },
    update,
  );

  // 重查不到（更新後公會剛好被解散）就退回更新前那份；顯示端只取 club.name，這次更新不會動到名稱。
  const after = await guildClubService.getClubById(client, m.guild_club_id);
  return { ok: true, club: after || club, applied };
};
