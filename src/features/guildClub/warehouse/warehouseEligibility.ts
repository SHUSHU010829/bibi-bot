import type { Client } from "discord.js";
import type { WithId } from "mongodb";
import { guildWarehouse } from "../../../config";
import { dayKeyOf, resolveSettings } from "./warehouseSettings";
import type {
  GuildClub,
  GuildClubMember,
  GuildWarehouseDaily,
} from "../../../types/db";

type ClubForChecks = Pick<GuildClub, "level" | "warehouse_settings">;
type MemberForChecks = Pick<
  GuildClubMember,
  "joined_at" | "total_donated" | "warehouse_donated_value"
>;

export const checkUnlockLevel = (
  club: Pick<GuildClub, "level"> | null | undefined,
):
  | { ok: true }
  | { ok: false; reason: "club_level_locked"; need: number; have: number } => {
  const need = guildWarehouse?.unlockLevel || 2;
  if ((club?.level || 1) < need) {
    return {
      ok: false,
      reason: "club_level_locked",
      need,
      have: club?.level || 1,
    };
  }
  return { ok: true };
};

export const checkTenure = (
  membership: MemberForChecks,
  club: ClubForChecks | null | undefined,
):
  | { ok: true }
  | {
      ok: false;
      reason: "tenure_not_enough";
      needHours: number;
      haveHours: number;
      readyAt: number;
    } => {
  const { tenureHours } = resolveSettings(club);
  const joinedAt = new Date(membership.joined_at).getTime();
  const elapsedMs = Date.now() - joinedAt;
  const needMs = tenureHours * 3600 * 1000;
  if (elapsedMs < needMs) {
    return {
      ok: false,
      reason: "tenure_not_enough",
      needHours: tenureHours,
      haveHours: Math.floor(elapsedMs / 3600000),
      readyAt: joinedAt + needMs,
    };
  }
  return { ok: true };
};

export const checkContribution = (
  membership: MemberForChecks,
  club: ClubForChecks | null | undefined,
):
  | { ok: true }
  | {
      ok: false;
      reason: "contribution_not_enough";
      need: number;
      have: number;
    } => {
  const { minContribution } = resolveSettings(club);
  const have =
    (membership.total_donated || 0) +
    (membership.warehouse_donated_value || 0);
  if (have < minContribution) {
    return {
      ok: false,
      reason: "contribution_not_enough",
      need: minContribution,
      have,
    };
  }
  return { ok: true };
};

export const getDailyDoc = (
  client: Client,
  userId: string,
  guildId: string,
): Promise<WithId<GuildWarehouseDaily> | null> =>
  client.guildClubWarehouseDailyCollection.findOne({
    user_id: userId,
    guildId,
    day_key: dayKeyOf(),
  });

export const checkDailyLimit = async (
  client: Client,
  { userId, guildId }: { userId: string; guildId: string },
  club: ClubForChecks | null | undefined,
  itemId: string,
): Promise<
  | { ok: false; reason: "daily_limit_reached"; used: number; max: number }
  | { ok: false; reason: "item_already_taken_today"; item_id: string }
  | { ok: true; used: number; max: number }
> => {
  const { dailyMaxTimes } = resolveSettings(club);
  const doc = await getDailyDoc(client, userId, guildId);
  const taken = doc?.items_taken || [];
  const used = doc?.times_used || 0;
  if (used >= dailyMaxTimes) {
    return {
      ok: false,
      reason: "daily_limit_reached",
      used,
      max: dailyMaxTimes,
    };
  }
  if (taken.includes(itemId)) {
    return { ok: false, reason: "item_already_taken_today", item_id: itemId };
  }
  return { ok: true, used, max: dailyMaxTimes };
};

export const checkSelfDepositLock = async (
  client: Client,
  { userId }: { userId: string },
  itemId: string,
): Promise<
  | { ok: true }
  | {
      ok: false;
      reason: "self_deposit_24h_lock";
      qty: number;
      unlock_at: number;
    }
> => {
  const sinceMs = guildWarehouse?.selfDepositLockMs || 86400000;
  const since = new Date(Date.now() - sinceMs);
  const recent = await client.guildClubWarehouseLogsCollection.findOne({
    user_id: userId,
    item_id: itemId,
    action: "deposit",
    created_at: { $gte: since },
  });
  if (recent) {
    return {
      ok: false,
      reason: "self_deposit_24h_lock",
      qty: recent.qty,
      unlock_at: new Date(recent.created_at).getTime() + sinceMs,
    };
  }
  return { ok: true };
};
