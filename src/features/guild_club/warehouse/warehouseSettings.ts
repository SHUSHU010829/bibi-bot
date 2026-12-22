import { guildWarehouse } from "../../../config";
import type {
  GuildClub,
  GuildClubWarehouseSettings,
} from "../../../types/db";

/** config/guild_warehouse.json 的 items[] */
export interface WarehouseItemDef {
  /** 這個物品收在玩家的哪個袋子；guild_only 是熔爐產物，不會進玩家身上 */
  kind: "backpack" | "fish_bag" | "veggie_bag" | "guild_only";
  name: string;
  emoji: string;
  perTakeMaxDefault: number;
  perTakeMaxRange: [number, number];
  capacityDefault: number;
  unitPrice: number;
  /** 熔爐產物：不能存入 / 提領 / 寄賣，只能在公會內部用掉 */
  craftedOnly?: boolean;
}

/** itemDef 的結果再補上自己的 id（供 view 與 profile 欄位名用） */
export type WarehouseItem = WarehouseItemDef & { _id: string };

export interface WithdrawCfg {
  dailyMaxTimesDefault: number;
  dailyMaxTimesRange: [number, number];
  feeRateDefault: number;
  feeRateRange: [number, number];
  feeMinAbsolute: number;
  tenureHoursDefault: number;
  tenureHoursRange: [number, number];
  minContributionDefault: number;
  minContributionRange: [number, number];
}

/** resolveSettings 的結果：override 夾在 config 範圍內之後的實際參數 */
export interface ResolvedWarehouseSettings {
  dailyMaxTimes: number;
  feeRate: number;
  feeMinAbsolute: number;
  tenureHours: number;
  minContribution: number;
}

const withdrawCfg = (): WithdrawCfg =>
  (guildWarehouse?.withdraw || {}) as unknown as WithdrawCfg;

const itemsCfg = (): Record<string, WarehouseItemDef> =>
  (guildWarehouse?.items || {}) as unknown as Record<string, WarehouseItemDef>;

export const dayKeyOf = (date: Date = new Date()): string => {
  const offsetMs = 8 * 3600 * 1000;
  const local = new Date(date.getTime() + offsetMs);
  return local.toISOString().slice(0, 10);
};

const clamp = (v: number, lo: number, hi: number): number =>
  Math.min(hi, Math.max(lo, v));

export const itemDef = (itemId: string): WarehouseItemDef | null =>
  itemsCfg()[itemId] || null;

export const allItemIds = (): string[] => Object.keys(itemsCfg());

// 倉庫物品的中文名 / emoji 只有這一份（CLAUDE.md UX #9）。emoji 的 fallback 各視圖
// 不同（公會面板用 📦、宴會面板留空），所以當參數傳進來。
export const itemName = (itemId: string): string =>
  itemDef(itemId)?.name || itemId;

export const itemEmojiOf = (itemId: string, fallback = ""): string =>
  itemDef(itemId)?.emoji || fallback;

export const capacityFor = (
  itemId: string,
  clubLevel: number,
  override: GuildClubWarehouseSettings | undefined,
  club?: Pick<GuildClub, "buildings"> | null,
): number => {
  const def = itemDef(itemId);
  if (!def) return 0;
  const base = override?.capacity?.[itemId] ?? def.capacityDefault;
  const mult =
    (guildWarehouse.capacityLevelMultiplier as Record<string, number>)?.[
      String(clubLevel)
    ] ?? 1.0;
  const baseCap = Math.floor(base * mult);
  // 倉庫擴建建築加成：對每個物品額外加 Σ capacity_bonus。
  // require 放這裡避免 circular（buildingService → warehouseSettings 反向沒問題）。
  if (club) {
    try {
      const buildingService = require("../buildingService");
      return baseCap + buildingService.warehouseCapacityBonus(club);
    } catch (_) {
      return baseCap;
    }
  }
  return baseCap;
};

export const perTakeMaxFor = (
  itemId: string,
  override: GuildClubWarehouseSettings | undefined,
): number => {
  const def = itemDef(itemId);
  if (!def) return 0;
  const setVal = override?.perTakeMax?.[itemId];
  if (typeof setVal === "number") {
    const [lo, hi] = def.perTakeMaxRange;
    return clamp(setVal, lo, hi);
  }
  return def.perTakeMaxDefault;
};

export const resolveSettings = (
  club: Pick<GuildClub, "warehouse_settings"> | null | undefined,
): ResolvedWarehouseSettings => {
  const w = withdrawCfg();
  const override: GuildClubWarehouseSettings = club?.warehouse_settings || {};
  const pick = (
    key: "dailyMaxTimes" | "feeRate" | "tenureHours" | "minContribution",
    range: [number, number],
  ): number | undefined => {
    const v = override[key];
    if (typeof v === "number") {
      const [lo, hi] = range;
      return clamp(v, lo, hi);
    }
    return undefined;
  };
  return {
    dailyMaxTimes:
      pick("dailyMaxTimes", w.dailyMaxTimesRange) ?? w.dailyMaxTimesDefault,
    feeRate: pick("feeRate", w.feeRateRange) ?? w.feeRateDefault,
    feeMinAbsolute: w.feeMinAbsolute,
    tenureHours: pick("tenureHours", w.tenureHoursRange) ?? w.tenureHoursDefault,
    minContribution:
      pick("minContribution", w.minContributionRange) ??
      w.minContributionDefault,
  };
};

export const calcFee = (
  itemId: string,
  qty: number,
  club: Pick<GuildClub, "warehouse_settings"> | null | undefined,
): number => {
  const def = itemDef(itemId);
  if (!def) return 0;
  const settings = resolveSettings(club);
  const raw = def.unitPrice * qty * settings.feeRate;
  return Math.max(settings.feeMinAbsolute, Math.ceil(raw));
};

export const marketValue = (itemId: string, qty: number): number => {
  const def = itemDef(itemId);
  if (!def) return 0;
  return def.unitPrice * qty;
};

export const contributionFromDeposit = (itemId: string, qty: number): number =>
  Math.floor(
    marketValue(itemId, qty) * (guildWarehouse.depositContributionRate || 0),
  );
