import "colors";
import type { Client } from "discord.js";
import type { WithId } from "mongodb";
import { guildBuildings } from "../../config";
import * as guildClubService from "./guildClubService";
import { fields } from "../../types/mongo";
import type {
  GuildClub,
  GuildWarehouseLog,
  GuildWarehouseRow,
} from "../../types/db";

/** config/guild_buildings.json 的 kinds[].levels[] */
interface BuildingLevelRow {
  level: number;
  /** 資源 id → 數量；coins 走金庫，其餘走公會倉庫 */
  cost?: Record<string, number>;
  buffs?: Array<{ type: string; value: number }>;
  /** 倉庫擴建專用：每個物品的容量加成 */
  capacity_bonus?: number;
}

/** config/guild_buildings.json 的 kinds[] */
interface BuildingKindDef {
  label: string;
  emoji: string;
  maxLevel: number;
  unlockClubLevel?: number;
  levels: BuildingLevelRow[];
}

interface BuildingsCfg {
  enabled?: boolean;
  unlockClubLevel?: number;
  kinds?: Record<string, BuildingKindDef>;
}

/**
 * 建築提供的加成。全部 optional：沒蓋 / 沒公會時是空物件，
 * 呼叫端一律 `buffs.xxx_pct || 0` 取值。
 */
export interface BuildingBuffs {
  boss_damage_pct?: number;
  combat_durability_save_pct?: number;
  cooking_crit_pct?: number;
  crit_rate_pct?: number;
  dungeon_damage_pct?: number;
  equipment_max_durability_pct?: number;
  equipment_repair_discount_pct?: number;
  farm_growth_reduction_pct?: number;
  farm_low_tier_extra_count?: number;
  fishing_cooldown_pct?: number;
  fishing_success_rate_pct?: number;
  harvest_coin_pct?: number;
  mining_cooldown_pct?: number;
  mining_luck_pct?: number;
}

type BuildingBuffType = keyof BuildingBuffs;

// config 推出來的 cost 會變成「每個 level 各自的字面值」聯集，一律當成 Record 看
const buildingCfg = (): BuildingsCfg =>
  (guildBuildings || {}) as unknown as BuildingsCfg;

export const allKinds = (): string[] => Object.keys(buildingCfg().kinds || {});

export const kindDef = (kind: string): BuildingKindDef | null =>
  buildingCfg().kinds?.[kind] || null;

export const levelRow = (
  kind: string,
  level: number,
): BuildingLevelRow | null =>
  (kindDef(kind)?.levels || []).find((l) => l.level === level) || null;

export const nextLevelRow = (
  kind: string,
  currentLevel: number,
): BuildingLevelRow | null =>
  (kindDef(kind)?.levels || []).find((l) => l.level === currentLevel + 1) ||
  null;

// 每種建築可獨立設 unlockClubLevel；缺則 fallback 到 root 設定。
export const unlockClubLevelOf = (kind: string): number =>
  kindDef(kind)?.unlockClubLevel || buildingCfg().unlockClubLevel || 2;

// 查使用者所屬公會的建築 buff（給 farmService / cookService / mineService 等呼叫）。
// 沒公會或公會解散 → 空物件。所有非主要流程 catch 吞掉，不擋玩家動作。
export async function getMemberBuildingBuffs(
  client: Client,
  userId: string,
  guildId: string,
): Promise<BuildingBuffs> {
  if (!guildBuildings?.enabled) return {};
  if (!client?.guildClubMembersCollection || !client?.guildsClubCollection)
    return {};
  const m = await client.guildClubMembersCollection
    .findOne({ userId, guildId })
    .catch(() => null);
  if (!m) return {};
  const club = await client.guildsClubCollection
    .findOne({ guild_club_id: m.guild_club_id, disbanded_at: null })
    .catch(() => null);
  if (!club) return {};
  return buildingsBuffs(club);
}

// 倉庫擴建：累加 [≤lv] 的 capacity_bonus
export const warehouseCapacityBonus = (
  club: Pick<GuildClub, "buildings"> | null | undefined,
): number => {
  if (!guildBuildings?.enabled) return 0;
  const lv = guildClubService.buildingsOf(club).warehouse;
  if (lv === 0) return 0;
  let total = 0;
  for (const row of buildingCfg().kinds?.warehouse?.levels || []) {
    if (row.level <= lv) total += row.capacity_bonus || 0;
  }
  return total;
};

// 取礦坑 / 訓練場目前等級對應「該等級行」的 buffs（覆蓋式，不累加之前等級；
// PDF 表上已給累積總值，所以只看當前 row 即可）。
export const buildingsBuffs = (
  club: Pick<GuildClub, "buildings"> | null | undefined,
): BuildingBuffs => {
  if (!guildBuildings?.enabled) return {};
  const out: BuildingBuffs = {};
  const lvByKind = guildClubService.buildingsOf(club);
  for (const kind of allKinds()) {
    if (kind === "warehouse") continue;
    const lv = lvByKind[kind as keyof typeof lvByKind] || 0;
    if (lv === 0) continue;
    const row = levelRow(kind, lv);
    for (const b of row?.buffs || []) {
      const type = b.type as BuildingBuffType;
      out[type] = (out[type] || 0) + (b.value || 0);
    }
  }
  return out;
};

export interface UpgradeLack {
  resource: string;
  need: number;
  have: number;
}

type UpgradeRequirements =
  | {
      ok: boolean;
      lacks: UpgradeLack[];
      nextLevel: number;
      cost: Record<string, number>;
      reason?: undefined;
    }
  | { ok: false; reason: "unknown_kind" }
  | { ok: false; reason: "max_level_reached"; current: number };

// 依「下一級」row 算所需材料 + 是否夠用；不夠的列出 lacks。
export const checkUpgradeRequirements = async (
  client: Client,
  club: Pick<GuildClub, "guild_club_id" | "buildings" | "treasury_current">,
  kind: string,
): Promise<UpgradeRequirements> => {
  const cfg = kindDef(kind);
  if (!cfg) return { ok: false, reason: "unknown_kind" };
  const lv = guildClubService.buildingsOf(club)[kind as "mine"] || 0;
  const next = nextLevelRow(kind, lv);
  if (!next) return { ok: false, reason: "max_level_reached", current: lv };

  const lacks: UpgradeLack[] = [];
  const costs = next.cost || {};
  for (const [resource, need] of Object.entries(costs)) {
    if (resource === "coins") {
      const have = club.treasury_current || 0;
      if (have < need) lacks.push({ resource, need, have });
      continue;
    }
    const row = await client.guildClubWarehouseCollection.findOne({
      guild_club_id: club.guild_club_id,
      item_id: resource,
    });
    const have = row?.available_qty || 0;
    if (have < need) lacks.push({ resource, need, have });
  }
  return { ok: lacks.length === 0, lacks, nextLevel: next.level, cost: costs };
};

type UpgradeResult =
  | {
      ok: true;
      club: WithId<GuildClub>;
      kind: string;
      fromLevel: number;
      toLevel: number;
      cost: Record<string, number>;
    }
  | { ok: false; reason: "disabled" }
  | { ok: false; reason: "not_in_club" }
  | { ok: false; reason: "not_manager" }
  | { ok: false; reason: "unknown_kind" }
  | { ok: false; reason: "club_missing" }
  | { ok: false; reason: "club_level_locked"; need: number; have: number }
  | { ok: false; reason: "max_level_reached"; current: number }
  | { ok: false; reason: "insufficient_resources"; lacks: UpgradeLack[] }
  | { ok: false; reason: "race_lost"; item_id: string }
  | { ok: false; reason: "race_lost_club" };

export const upgradeBuilding = async (
  client: Client,
  {
    userId,
    guildId,
    kind,
  }: { userId: string; guildId: string; kind: string },
): Promise<UpgradeResult> => {
  if (!guildBuildings?.enabled) return { ok: false, reason: "disabled" };

  const membership = await guildClubService.getMembership(
    client,
    userId,
    guildId,
  );
  if (!membership) return { ok: false, reason: "not_in_club" };
  if (!guildClubService.isManager(membership.role))
    return { ok: false, reason: "not_manager" };

  const cfg = kindDef(kind);
  if (!cfg) return { ok: false, reason: "unknown_kind" };

  const club = await guildClubService.getClubById(
    client,
    membership.guild_club_id,
  );
  if (!club) return { ok: false, reason: "club_missing" };

  const need = unlockClubLevelOf(kind);
  if ((club.level || 1) < need)
    return { ok: false, reason: "club_level_locked", need, have: club.level || 1 };

  const check = await checkUpgradeRequirements(client, club, kind);
  // 滿級 / 未知種類要原樣往上傳：呼叫端的錯誤畫面有這兩個分支，
  // 以前一律回 insufficient_resources（而且 lacks 是 undefined）會讓按鈕只回「系統錯誤」。
  if (check.reason) return check;
  if (!check.ok)
    return { ok: false, reason: "insufficient_resources", lacks: check.lacks };

  const currentLv = guildClubService.buildingsOf(club)[kind as "mine"] || 0;
  const costs = check.cost;
  const coinsNeed = costs.coins || 0;
  const itemCosts = Object.entries(costs).filter(([k]) => k !== "coins");

  const consumed: Array<{ itemId: string; qty: number }> = [];
  for (const [itemId, qty] of itemCosts) {
    const res = await client.guildClubWarehouseCollection.findOneAndUpdate(
      {
        guild_club_id: club.guild_club_id,
        item_id: itemId,
        available_qty: { $gte: qty },
      },
      {
        $inc: { qty: -qty, available_qty: -qty },
        $set: fields<GuildWarehouseRow>({ updated_at: new Date() }),
      },
      { returnDocument: "after" },
    );
    if (!res) {
      for (const c of consumed) {
        await client.guildClubWarehouseCollection
          .updateOne(
            { guild_club_id: club.guild_club_id, item_id: c.itemId },
            {
              $inc: { qty: c.qty, available_qty: c.qty },
              $set: fields<GuildWarehouseRow>({ updated_at: new Date() }),
            },
          )
          .catch(() => {});
      }
      return { ok: false, reason: "race_lost", item_id: itemId };
    }
    consumed.push({ itemId, qty });
  }

  const newDoc = await client.guildsClubCollection.findOneAndUpdate(
    {
      guild_club_id: club.guild_club_id,
      // currentLv === 0 時要匹配舊公會「buildings.kind 不存在」的文件
      $or:
        currentLv === 0
          ? [
              { [`buildings.${kind}`]: 0 },
              { [`buildings.${kind}`]: { $exists: false } },
            ]
          : [{ [`buildings.${kind}`]: currentLv }],
      treasury_current: { $gte: coinsNeed },
    },
    {
      $set: { [`buildings.${kind}`]: check.nextLevel, updated_at: new Date() },
      $inc: { treasury_current: -coinsNeed },
    },
    { returnDocument: "after" },
  );
  if (!newDoc) {
    for (const c of consumed) {
      await client.guildClubWarehouseCollection
        .updateOne(
          { guild_club_id: club.guild_club_id, item_id: c.itemId },
          {
            $inc: { qty: c.qty, available_qty: c.qty },
            $set: fields<GuildWarehouseRow>({ updated_at: new Date() }),
          },
        )
        .catch(() => {});
    }
    return { ok: false, reason: "race_lost_club" };
  }

  const now = new Date();
  await client.guildClubWarehouseLogsCollection
    .insertMany(
      consumed.map(
        (c): GuildWarehouseLog => ({
          guild_club_id: club.guild_club_id,
          user_id: userId,
          action: "building_upgrade",
          item_id: c.itemId,
          qty: c.qty,
          fee: 0,
          market_value: 0,
          created_at: now,
        }),
      ),
    )
    .catch(() => {});
  if (coinsNeed > 0) {
    await client.guildClubLogsCollection
      .insertOne({
        guild_club_id: club.guild_club_id,
        user_id: userId,
        amount: -coinsNeed,
        source: "building_upgrade",
        meta: { kind, fromLevel: currentLv, toLevel: check.nextLevel },
        createdAt: now,
      })
      .catch(() => {});
  }

  return {
    ok: true,
    club: newDoc,
    kind,
    fromLevel: currentLv,
    toLevel: check.nextLevel,
    cost: costs,
  };
};

// 鐵匠鋪 equipment_max_durability_pct → 有效耐久上限（鎬 / 劍 / 盾 / 釣竿共用）。
// baseMax 為玩家儲存的「原始上限」（config durability，可能被劣質磨石 -10）。
// 加成不寫進 DB：改由讀取端動態換算，玩家目前公會狀態變了就即時反映。
export function effectiveMaxDurability(
  baseMax: number | null | undefined,
  pct: number,
): number {
  // 非數字原樣回傳（舊資料的欄位可能沒寫入過），呼叫端一律直接拿去做加法
  if (typeof baseMax !== "number") return baseMax as unknown as number;
  const p = Number(pct) || 0;
  if (p <= 0) return baseMax;
  return Math.floor(baseMax * (1 + p / 100));
}

// 查玩家目前公會鐵匠鋪提供的裝備耐久上限加成（%）；沒公會 → 0。
export async function getEquipmentMaxDurabilityPct(
  client: Client,
  userId: string,
  guildId: string,
): Promise<number> {
  const buffs = await getMemberBuildingBuffs(client, userId, guildId).catch(
    () => ({}) as BuildingBuffs,
  );
  return buffs.equipment_max_durability_pct || 0;
}
