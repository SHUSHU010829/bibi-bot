import { DateTime } from "luxon";
import type { Client } from "discord.js";
import * as twitchPerks from "./twitchPerks";
import type { MiningProfile } from "../../types/db";
import type { MemberLike } from "../../utils/memberRoles";
import { requireIsoDate } from "../../utils/isoDate";

export type FreeActionKind = "mine" | "fish";

interface KindDef {
  perkKey: "dailyFreeMines" | "dailyFreeFishes";
  dateField: "free_mine_used_date" | "free_fish_used_date";
  countField: "free_mine_used_count" | "free_fish_used_count";
}

// Twitch 訂閱者的「每日免冷卻次數」（挖礦 / 釣魚共用同一套邏輯，額度各自獨立）。
// 每日額度依當下的訂閱身分即時算，DB 只存當日已用次數——退訂當天額度立刻歸零，
// 不像發道具那樣留在身上，也無法囤積到活動日一次爆發。
const KINDS: Record<FreeActionKind, KindDef> = {
  mine: {
    perkKey: "dailyFreeMines",
    dateField: "free_mine_used_date",
    countField: "free_mine_used_count",
  },
  fish: {
    perkKey: "dailyFreeFishes",
    dateField: "free_fish_used_date",
    countField: "free_fish_used_count",
  },
};

export interface FreeActionState {
  kind: FreeActionKind;
  limit: number;
  used: number;
  left: number;
  date: string;
}

const todayKey = (): string => requireIsoDate(DateTime.now().setZone("Asia/Taipei"));

export function resolve(
  kind: FreeActionKind,
  profile: MiningProfile | null | undefined,
  member: MemberLike,
): FreeActionState {
  const k = KINDS[kind];
  const limit = twitchPerks.resolvePerks(member)?.[k.perkKey] || 0;
  const date = todayKey();
  const used = profile?.[k.dateField] === date ? profile[k.countField] || 0 : 0;
  return { kind, limit, used, left: Math.max(0, limit - used), date };
}

// 原子扣一次額度：跨日自動歸零後再 +1。額度已滿或並發搶輸回 false。
export async function claim(
  client: Client,
  userId: string,
  guildId: string,
  { kind, limit, date }: Pick<FreeActionState, "kind" | "limit" | "date">,
): Promise<boolean> {
  const { dateField, countField } = KINDS[kind];
  const res = await client.miningProfilesCollection.updateOne(
    {
      userId,
      guildId,
      $or: [{ [dateField]: { $ne: date } }, { [countField]: { $lt: limit } }],
    },
    [
      {
        $set: {
          [dateField]: date,
          [countField]: {
            $cond: [
              { $eq: [`$${dateField}`, date] },
              { $add: [{ $ifNull: [`$${countField}`, 0] }, 1] },
              1,
            ],
          },
          updatedAt: "$$NOW",
        },
      },
    ],
  );
  return res.modifiedCount > 0;
}
