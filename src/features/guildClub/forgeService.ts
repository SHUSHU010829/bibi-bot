import "colors";
import type { Client } from "discord.js";
import type { WithId } from "mongodb";
import { guildForge } from "../../config";
import * as guildClubService from "./guildClubService";
import { capacityFor } from "./warehouse/warehouseSettings";
import { fields } from "../../types/mongo";
import type {
  GuildClub,
  GuildWarehouseLog,
  GuildWarehouseRow,
} from "../../types/db";

/** config/guild_forge.json 的 forge.recipes[] */
export interface ForgeRecipe {
  label: string;
  inputs: Record<string, number>;
  output?: number;
  requiresForgeLevel?: number;
}

/** forge.upgrades[] / refinery.upgrades[] 共用的一列 */
interface UpgradeRow {
  fromLevel: number;
  toLevel: number;
  cost: number;
  /** 熔爐升級解鎖的配方 key */
  unlocks?: string[];
  /** 精煉站升級提供的素材折扣（%） */
  discountPct?: number;
  /** 高階精煉站升級額外要的倉庫材料 */
  materials?: Record<string, number>;
}

interface ForgeSectionCfg {
  label?: string;
  emoji?: string;
  unlockClubLevel?: number;
  maxLevel?: number;
  upgrades?: UpgradeRow[];
  recipes?: Record<string, ForgeRecipe>;
}

const forgeCfg = (): ForgeSectionCfg =>
  (guildForge?.forge || {}) as unknown as ForgeSectionCfg;

const refineryCfg = (): ForgeSectionCfg =>
  (guildForge?.refinery || {}) as unknown as ForgeSectionCfg;

export const recipeDef = (recipeKey: string): ForgeRecipe | null =>
  forgeCfg().recipes?.[recipeKey] || null;

export const allRecipeKeys = (): string[] =>
  Object.keys(forgeCfg().recipes || {});

export const upgradeForgeRow = (fromLv: number): UpgradeRow | null =>
  (forgeCfg().upgrades || []).find((u) => u.fromLevel === fromLv) || null;

export const upgradeRefineryRow = (fromLv: number): UpgradeRow | null =>
  (refineryCfg().upgrades || []).find((u) => u.fromLevel === fromLv) || null;

export const discountPctFor = (refineryLevel: number): number => {
  if (!refineryLevel) return 0;
  const row = (refineryCfg().upgrades || []).find(
    (u) => u.toLevel === refineryLevel,
  );
  return row?.discountPct || 0;
};

// 算配方在精煉站等級下實扣的素材數。整體百分比折扣，向上取整避免免費漏洞。
export const getEffectiveInputs = (
  recipeKey: string,
  refineryLevel: number,
): Record<string, number> | null => {
  const recipe = recipeDef(recipeKey);
  if (!recipe) return null;
  const pct = discountPctFor(refineryLevel);
  const factor = (100 - pct) / 100;
  const out: Record<string, number> = {};
  for (const [k, v] of Object.entries(recipe.inputs)) {
    out[k] = Math.max(1, Math.ceil(v * factor));
  }
  return out;
};

type UnlockCheck =
  | { ok: true }
  | { ok: false; reason: "unknown_recipe" }
  | {
      ok: false;
      reason: "recipe_locked";
      needForgeLevel: number | undefined;
      haveForgeLevel: number;
    };

const ensureRecipeUnlocked = (
  recipeKey: string,
  forgeLevel: number,
): UnlockCheck => {
  const recipe = recipeDef(recipeKey);
  if (!recipe) return { ok: false, reason: "unknown_recipe" };
  if (forgeLevel < (recipe.requiresForgeLevel || 1)) {
    return {
      ok: false,
      reason: "recipe_locked",
      needForgeLevel: recipe.requiresForgeLevel,
      haveForgeLevel: forgeLevel,
    };
  }
  return { ok: true };
};

type ConsumeResult =
  | { ok: true; item_id?: undefined }
  | { ok: false; reason: "not_enough_in_warehouse"; item_id: string };

// 單原子操作從多個 warehouse rows 扣料；任何一個失敗就 rollback 已扣的。
const consumeWarehouseInputs = async (
  client: Client,
  guildClubId: string,
  inputs: Record<string, number>,
): Promise<ConsumeResult> => {
  const consumed: Array<{ itemId: string; qty: number }> = [];
  for (const [itemId, qty] of Object.entries(inputs)) {
    const res = await client.guildClubWarehouseCollection.findOneAndUpdate(
      {
        guild_club_id: guildClubId,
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
            { guild_club_id: guildClubId, item_id: c.itemId },
            {
              $inc: { qty: c.qty, available_qty: c.qty },
              $set: fields<GuildWarehouseRow>({ updated_at: new Date() }),
            },
          )
          .catch(() => {});
      }
      return { ok: false, reason: "not_enough_in_warehouse", item_id: itemId };
    }
    consumed.push({ itemId, qty });
  }
  return { ok: true };
};

const writeOutputToWarehouse = async (
  client: Client,
  guildClubId: string,
  itemId: string,
  qty: number,
): Promise<void> => {
  await client.guildClubWarehouseCollection.updateOne(
    { guild_club_id: guildClubId, item_id: itemId },
    {
      $setOnInsert: fields<GuildWarehouseRow>({
        guild_club_id: guildClubId,
        item_id: itemId,
        pending: [],
      }),
      $inc: { qty, available_qty: qty },
      $set: fields<GuildWarehouseRow>({ updated_at: new Date() }),
    },
    { upsert: true },
  );
};

export interface InputLack {
  item_id: string;
  need: number;
  have: number;
}

type CraftResult =
  | {
      ok: true;
      club: WithId<GuildClub>;
      recipeKey: string;
      recipe: ForgeRecipe;
      qty: number;
      inputsUsed: Record<string, number>;
      outputQty: number;
      discountPct: number;
    }
  | { ok: false; reason: "disabled" }
  | { ok: false; reason: "invalid_qty" }
  | { ok: false; reason: "not_in_club" }
  | { ok: false; reason: "club_missing" }
  | { ok: false; reason: "club_level_locked"; need: number; have: number }
  | { ok: false; reason: "forge_not_built"; need_club_level: number }
  | Exclude<UnlockCheck, { ok: true }>
  | { ok: false; reason: "insufficient_inputs"; lacks: InputLack[] }
  | {
      ok: false;
      reason: "capacity_exceeded";
      item_id: string;
      have: number;
      cap: number;
      add: number;
    }
  | Exclude<ConsumeResult, { ok: true }>;

export const craft = async (
  client: Client,
  {
    userId,
    guildId,
    recipeKey,
    qty,
  }: { userId: string; guildId: string; recipeKey: string; qty: number },
): Promise<CraftResult> => {
  if (!guildForge?.enabled) return { ok: false, reason: "disabled" };
  if (!Number.isInteger(qty) || qty <= 0)
    return { ok: false, reason: "invalid_qty" };

  const membership = await guildClubService.getMembership(
    client,
    userId,
    guildId,
  );
  if (!membership) return { ok: false, reason: "not_in_club" };

  const club = await guildClubService.getClubById(
    client,
    membership.guild_club_id,
  );
  if (!club) return { ok: false, reason: "club_missing" };

  const need = forgeCfg().unlockClubLevel || 4;
  if ((club.level || 1) < need)
    return { ok: false, reason: "club_level_locked", need, have: club.level || 1 };

  const forgeLv = guildClubService.forgeLevelOf(club);
  if (forgeLv < 1)
    return { ok: false, reason: "forge_not_built", need_club_level: need };

  const unlock = ensureRecipeUnlocked(recipeKey, forgeLv);
  if (!unlock.ok) return unlock;

  const recipe = recipeDef(recipeKey)!;
  const refineryLv = guildClubService.refineryLevelOf(club);
  const perInputs = getEffectiveInputs(recipeKey, refineryLv)!;
  const totalInputs: Record<string, number> = {};
  for (const [k, v] of Object.entries(perInputs)) totalInputs[k] = v * qty;

  // 預檢：每個輸入在公會倉庫的 available_qty。先報缺料完整清單，不要扣到一半才失敗。
  const lacks: InputLack[] = [];
  for (const [itemId, itemNeed] of Object.entries(totalInputs)) {
    const row = await client.guildClubWarehouseCollection.findOne({
      guild_club_id: club.guild_club_id,
      item_id: itemId,
    });
    const have = row?.available_qty || 0;
    if (have < itemNeed) lacks.push({ item_id: itemId, need: itemNeed, have });
  }
  if (lacks.length > 0) return { ok: false, reason: "insufficient_inputs", lacks };

  // 容量檢查：產出物
  const outputQty = (recipe.output || 1) * qty;
  const totalCap = capacityFor(
    recipeKey,
    club.level,
    club.warehouse_settings,
    club,
  );
  const existing = await client.guildClubWarehouseCollection.findOne({
    guild_club_id: club.guild_club_id,
    item_id: recipeKey,
  });
  const current = existing?.qty || 0;
  if (current + outputQty > totalCap) {
    return {
      ok: false,
      reason: "capacity_exceeded",
      item_id: recipeKey,
      have: current,
      cap: totalCap,
      add: outputQty,
    };
  }

  const consume = await consumeWarehouseInputs(
    client,
    club.guild_club_id,
    totalInputs,
  );
  if (!consume.ok) return consume;

  await writeOutputToWarehouse(
    client,
    club.guild_club_id,
    recipeKey,
    outputQty,
  );

  const now = new Date();
  await client.guildClubWarehouseLogsCollection
    .insertMany([
      ...Object.entries(totalInputs).map(
        ([item_id, q]): GuildWarehouseLog => ({
          guild_club_id: club.guild_club_id,
          user_id: userId,
          action: "forge_consume",
          item_id,
          qty: q,
          fee: 0,
          market_value: 0,
          created_at: now,
        }),
      ),
      {
        guild_club_id: club.guild_club_id,
        user_id: userId,
        action: "forge_produce",
        item_id: recipeKey,
        qty: outputQty,
        fee: 0,
        market_value: 0,
        created_at: now,
      },
    ])
    .catch(() => {});

  return {
    ok: true,
    club,
    recipeKey,
    recipe,
    qty,
    inputsUsed: totalInputs,
    outputQty,
    discountPct: discountPctFor(refineryLv),
  };
};

type UpgradeResult =
  | {
      ok: true;
      club: WithId<GuildClub>;
      fromLevel: number;
      toLevel: number;
      cost: number;
      materials?: Record<string, number>;
    }
  | { ok: false; reason: "disabled" }
  | { ok: false; reason: "not_in_club" }
  | { ok: false; reason: "not_manager" }
  | { ok: false; reason: "club_missing" }
  | { ok: false; reason: "club_level_locked"; need: number; have: number }
  | { ok: false; reason: "max_level_reached"; current: number }
  | { ok: false; reason: "insufficient_treasury"; need: number; have: number }
  | {
      ok: false;
      reason: "insufficient_materials";
      item_id: string;
      need: number;
      have: number;
    }
  | { ok: false; reason: "race_lost" };

export const upgradeForge = async (
  client: Client,
  { userId, guildId }: { userId: string; guildId: string },
): Promise<UpgradeResult> => {
  if (!guildForge?.enabled) return { ok: false, reason: "disabled" };

  const membership = await guildClubService.getMembership(
    client,
    userId,
    guildId,
  );
  if (!membership) return { ok: false, reason: "not_in_club" };
  if (!guildClubService.isManager(membership.role))
    return { ok: false, reason: "not_manager" };

  const club = await guildClubService.getClubById(
    client,
    membership.guild_club_id,
  );
  if (!club) return { ok: false, reason: "club_missing" };

  const need = forgeCfg().unlockClubLevel || 4;
  if ((club.level || 1) < need)
    return { ok: false, reason: "club_level_locked", need, have: club.level || 1 };

  const currentLv = guildClubService.forgeLevelOf(club);
  const upgrade = upgradeForgeRow(currentLv);
  if (!upgrade)
    return { ok: false, reason: "max_level_reached", current: currentLv };

  if ((club.treasury_current || 0) < upgrade.cost)
    return {
      ok: false,
      reason: "insufficient_treasury",
      need: upgrade.cost,
      have: club.treasury_current || 0,
    };

  const newDoc = await client.guildsClubCollection.findOneAndUpdate(
    {
      guild_club_id: club.guild_club_id,
      // currentLv === 0 時也要匹配舊公會「欄位不存在」的文件
      $or:
        currentLv === 0
          ? [{ forge_level: 0 }, { forge_level: { $exists: false } }]
          : [{ forge_level: currentLv }],
      treasury_current: { $gte: upgrade.cost },
    },
    {
      $set: fields<GuildClub>({
        forge_level: upgrade.toLevel,
        updated_at: new Date(),
      }),
      $inc: { treasury_current: -upgrade.cost },
    },
    { returnDocument: "after" },
  );
  if (!newDoc) return { ok: false, reason: "race_lost" };

  await client.guildClubLogsCollection
    .insertOne({
      guild_club_id: club.guild_club_id,
      user_id: userId,
      amount: -upgrade.cost,
      source: "forge_upgrade",
      meta: { fromLevel: currentLv, toLevel: upgrade.toLevel },
      createdAt: new Date(),
    })
    .catch(() => {});

  return {
    ok: true,
    club: newDoc,
    fromLevel: currentLv,
    toLevel: upgrade.toLevel,
    cost: upgrade.cost,
  };
};

export const upgradeRefinery = async (
  client: Client,
  { userId, guildId }: { userId: string; guildId: string },
): Promise<UpgradeResult> => {
  if (!guildForge?.enabled) return { ok: false, reason: "disabled" };

  const membership = await guildClubService.getMembership(
    client,
    userId,
    guildId,
  );
  if (!membership) return { ok: false, reason: "not_in_club" };
  if (!guildClubService.isManager(membership.role))
    return { ok: false, reason: "not_manager" };

  const club = await guildClubService.getClubById(
    client,
    membership.guild_club_id,
  );
  if (!club) return { ok: false, reason: "club_missing" };

  const need = refineryCfg().unlockClubLevel || 5;
  if ((club.level || 1) < need)
    return { ok: false, reason: "club_level_locked", need, have: club.level || 1 };

  const currentLv = guildClubService.refineryLevelOf(club);
  const upgrade = upgradeRefineryRow(currentLv);
  if (!upgrade)
    return { ok: false, reason: "max_level_reached", current: currentLv };

  if ((club.treasury_current || 0) < upgrade.cost)
    return {
      ok: false,
      reason: "insufficient_treasury",
      need: upgrade.cost,
      have: club.treasury_current || 0,
    };

  // 高階升級除了金庫還要材料（例：魔晶礦）。先扣材料，等級沒升成再還回去。
  const materials = upgrade.materials || {};
  if (Object.keys(materials).length > 0) {
    const consumed = await consumeWarehouseInputs(
      client,
      club.guild_club_id,
      materials,
    );
    if (!consumed.ok) {
      const row = await client.guildClubWarehouseCollection
        .findOne({
          guild_club_id: club.guild_club_id,
          item_id: consumed.item_id,
        })
        .catch(() => null);
      return {
        ok: false,
        reason: "insufficient_materials",
        item_id: consumed.item_id,
        // consumed.item_id 一定是 materials 的其中一把鑰匙（索引簽章證明不了）
        need: materials[consumed.item_id] as number,
        have: row?.available_qty || 0,
      };
    }
  }

  const newDoc = await client.guildsClubCollection.findOneAndUpdate(
    {
      guild_club_id: club.guild_club_id,
      $or:
        currentLv === 0
          ? [{ refinery_level: 0 }, { refinery_level: { $exists: false } }]
          : [{ refinery_level: currentLv }],
      treasury_current: { $gte: upgrade.cost },
    },
    {
      $set: fields<GuildClub>({
        refinery_level: upgrade.toLevel,
        updated_at: new Date(),
      }),
      $inc: { treasury_current: -upgrade.cost },
    },
    { returnDocument: "after" },
  );
  if (!newDoc) {
    for (const [itemId, qty] of Object.entries(materials)) {
      await client.guildClubWarehouseCollection
        .updateOne(
          { guild_club_id: club.guild_club_id, item_id: itemId },
          {
            $inc: { qty, available_qty: qty },
            $set: fields<GuildWarehouseRow>({ updated_at: new Date() }),
          },
        )
        .catch(() => {});
    }
    return { ok: false, reason: "race_lost" };
  }

  await client.guildClubLogsCollection
    .insertOne({
      guild_club_id: club.guild_club_id,
      user_id: userId,
      amount: -upgrade.cost,
      source: "refinery_upgrade",
      meta: { fromLevel: currentLv, toLevel: upgrade.toLevel, materials },
      createdAt: new Date(),
    })
    .catch(() => {});

  return {
    ok: true,
    club: newDoc,
    fromLevel: currentLv,
    toLevel: upgrade.toLevel,
    cost: upgrade.cost,
    materials,
  };
};
