// 傳說級以上的劍斷裂：紀錄、公告、每週排行榜、亡靈制詛咒的單一入口。
//
// 設計：
// - 哪些劍算「傳說級以上」由 config 的 weapons.<key>.legendaryTier 決定，
//   新增更高階的劍時只要在 dungeon.json 標記即可自動納入斷劍榜。
// - 每斷一次這類劍寫一筆 SwordBreaks（週榜資料源，TTL 由 connectDb 設）；
//   同時 $inc profile.legendary_sword_breaks 作為永久累積（全時榜 / 公告顯示）。
// - 週榜以「每週一」為切點結算（見 cronSchedule），當週斷最多者被烙上「亡靈制」詛咒。
// - 亡靈制一律 compute-on-read：只存 profile.active_undead_buff.expires_at，
//   加成值在 dungeonService 讀取時即時換算，狀態一過期就自動失效（不靠排程清欄位）。

import {
  ContainerBuilder,
  TextDisplayBuilder,
  SeparatorBuilder,
  MessageFlags,
  type Client,
  type SendableChannels,
} from "discord.js";
import { DateTime } from "luxon";

import { dungeon } from "../../config";
import { plainifyUserMentions } from "../../utils/plainifyUserMentions";
import type { MiningProfileDoc, SwordBreakDoc } from "../../types/db";
import { guildChannelId } from "../../features/guildSettings/service";
import logger = require("../../utils/logger");

export const LEGENDARY_SWORD = "legendary_sword";
export const MEDALS = ["🥇", "🥈", "🥉"];

const swordDefs = (dungeon?.weapons || {}) as Record<
  string,
  { name?: string; emoji?: string; legendaryTier?: boolean } | undefined
>;
const swordBreakerCfg = (dungeon?.swordBreaker || {}) as {
  enabled?: boolean;
  announceChannelId?: string;
  timezone?: string;
};
const undeadCfg = (dungeon?.undead || {}) as {
  atkPenaltyPct?: number;
  extraDurabilityCost?: number;
  curse?: { chancePct?: number; hpLossPct?: number; coinLoss?: number };
};

/** 一個週榜視窗（luxon 的 week 以週一為首，與挖礦週榜同界） */
export interface WeekWindow {
  start: Date;
  end: Date;
  startDt: DateTime;
  endDt: DateTime;
  label: string;
}

/** 這幾支只讀亡靈制欄位，normalize 過與沒過的 profile 都吃 */
type UndeadProfileLike = Pick<Partial<MiningProfileDoc>, "active_undead_buff"> | null | undefined;

function tz(): string {
  return swordBreakerCfg.timezone || "Asia/Taipei";
}

// 刻意不共用 equipDurabilityView.weaponLabel：那支查無此 key 時印 key 名，
// 斷劍公告的 fallback 要是「🔥 傳說之劍」而不是一串英文 id。
export function swordLabel(weaponKey: string = LEGENDARY_SWORD): string {
  const w = swordDefs[weaponKey] || {};
  return `${w.emoji || "🔥"} ${w.name || "傳說之劍"}`;
}

// 傳說級以上的劍（config 標記 legendaryTier），斷了才計入斷劍榜。
export function trackedSwords(): string[] {
  return Object.entries(swordDefs)
    .filter(([, w]) => w?.legendaryTier)
    .map(([key]) => key);
}

export function isTrackedSword(weaponKey: string | null | undefined): boolean {
  return !!swordDefs[weaponKey as string]?.legendaryTier;
}

// 文案用：列出所有會被計入斷劍榜的劍（「🔥 傳說之劍 / 🔮 傳說·魔晶劍」）。
export function trackedSwordsLabel(): string {
  const keys = trackedSwords();
  if (!keys.length) return swordLabel();
  return keys.map((k) => swordLabel(k)).join(" / ");
}

// ── 亡靈制 debuff（斷劍王的詛咒，compute-on-read）─────────
export function isUndeadActive(profile: UndeadProfileLike): boolean {
  const exp = profile?.active_undead_buff?.expires_at;
  return typeof exp === "number" && exp > Date.now();
}

// 亡靈制纏身時的地下城 ATK 懲罰（回傳正整數的懲罰幅度，呼叫端相減）。
export function undeadAtkPenaltyPct(profile: UndeadProfileLike): number {
  return isUndeadActive(profile) ? undeadCfg.atkPenaltyPct || 0 : 0;
}

// 亡靈制纏身時，每場戰鬥額外多扣的武器耐久（怨靈讓兵刃更快崩壞）。
export function undeadExtraDurabilityCost(profile: UndeadProfileLike): number {
  return isUndeadActive(profile) ? undeadCfg.extraDurabilityCost || 0 : 0;
}

/**
 * 亡靈制詛咒命中時的損失。hpDrained 是呼叫端（dungeonService）依 hpLossPct × HP 上限
 * 算完後寫回這個物件的實扣血量，結算面板讀的是它，所以列在契約裡。
 */
export interface UndeadCurse {
  hpLossPct: number;
  coinLoss: number;
  hpDrained?: number;
}

// 每場擲一次「亡靈軍團作祟」詛咒：命中則回傳損失，否則 null。
export function rollUndeadCurse(profile: UndeadProfileLike): UndeadCurse | null {
  if (!isUndeadActive(profile)) return null;
  const c = undeadCfg.curse || {};
  const chance = c.chancePct || 0;
  if (chance <= 0) return null;
  if (Math.random() * 100 >= chance) return null;
  return {
    hpLossPct: c.hpLossPct || 0,
    coinLoss: c.coinLoss || 0,
  };
}

// ── 每週視窗（luxon 的 week 以週一為首，與挖礦週榜同界）──
function windowOf(dt: DateTime): Omit<WeekWindow, "label"> {
  const start = dt.startOf("week");
  const end = start.plus({ weeks: 1 });
  return { start: start.toJSDate(), end: end.toJSDate(), startDt: start, endDt: end };
}

function labelOf(win: Omit<WeekWindow, "label">): string {
  const s = win.startDt.toFormat("M/d");
  const e = win.endDt.minus({ days: 1 }).toFormat("M/d");
  return `${s}–${e}`;
}

// 現在所屬的週視窗（給排行榜看即時榜）。
export function currentWindow(now: DateTime = DateTime.now().setZone(tz())): WeekWindow {
  const w = windowOf(now);
  return { ...w, label: labelOf(w) };
}

// 剛結束、待結算的週視窗（cron 在週一 00:05 跑時取此）。
export function previousWindow(now: DateTime = DateTime.now().setZone(tz())): WeekWindow {
  const w = windowOf(now.minus({ days: 1 }));
  return { ...w, label: labelOf(w) };
}

// ── 紀錄斷劍 ─────────────────────────────────────────────
export async function recordBreak(
  client: Client,
  { userId, guildId, weapon = LEGENDARY_SWORD }: { userId: string; guildId: string; weapon?: string },
): Promise<{ lifetime: number }> {
  const now = new Date();
  if (client.swordBreaksCollection) {
    await client.swordBreaksCollection
      .insertOne({ user_id: userId, guild_id: guildId, weapon, broken_at: now })
      .catch((e: Error) => logger.warn(`SwordBreaks insert: ${e.message}`));
  }
  let lifetime = 0;
  if (client.miningProfilesCollection) {
    const updated = await client.miningProfilesCollection
      .findOneAndUpdate(
        { userId, guildId },
        { $inc: { legendary_sword_breaks: 1 }, $set: { updatedAt: now } },
        { upsert: true, returnDocument: "after" },
      )
      .catch(() => null);
    lifetime =
      ((updated as { value?: MiningProfileDoc })?.value || (updated as MiningProfileDoc | null))
        ?.legendary_sword_breaks || 0;
  }
  return { lifetime };
}

export async function breakCountInWindow(
  client: Client,
  guildId: string,
  userId: string,
  win: WeekWindow,
): Promise<number> {
  if (!client.swordBreaksCollection) return 0;
  return client.swordBreaksCollection
    .countDocuments({
      guild_id: guildId,
      user_id: userId,
      broken_at: { $gte: win.start, $lt: win.end },
    })
    .catch(() => 0);
}

// ── 斷劍即時公告 ─────────────────────────────────────────
async function announceBreak(
  client: Client,
  {
    userId,
    guildId,
    weapon,
    where,
    weekly,
    lifetime,
  }: {
    userId: string;
    guildId: string;
    weapon?: string;
    where?: string;
    weekly: number;
    lifetime: number;
  },
): Promise<void> {
  const channelId = guildChannelId(guildId, "swordBreaker");
  if (!channelId) return;
  const ch = await client.channels.fetch(channelId).catch(() => null);
  if (!ch?.isTextBased?.()) return;
  // isTextBased() 窄化後仍含沒有 send() 的 PartialGroupDMChannel，所以另存一個可送訊息的型別
  const channel = ch as SendableChannels;

  const guild = client.guilds.cache.get(guildId);
  const who = plainifyUserMentions(guild, `<@${userId}>`);

  const container = new ContainerBuilder()
    .setAccentColor(0x992d22)
    .addTextDisplayComponents(
      new TextDisplayBuilder().setContent(
        `## 💥 ${swordLabel(weapon)} 應聲斷裂！`,
      ),
    )
    .addSeparatorComponents(new SeparatorBuilder())
    .addTextDisplayComponents(
      new TextDisplayBuilder().setContent(
        `${who} 在${where || "地下城"}硬生生把 ${swordLabel(weapon)} 砍斷了！\n` +
          `本週已斷 **${weekly}** 次 ・ 生涯累計 **${lifetime}** 次`,
      ),
    )
    .addTextDisplayComponents(
      new TextDisplayBuilder().setContent(
        "-# 斷劍榜每週一結算，本週斷最多的人將被封為 ☠️ 斷劍王，遭「亡靈制」詛咒纏身（debuff）。用 `/排行榜` → 斷劍王 查看戰況。",
      ),
    );

  await channel
    .send({
      components: [container],
      flags: MessageFlags.IsComponentsV2,
      allowedMentions: { parse: [] },
    })
    .catch(() => {});
}

// dungeonService 在偵測到傳說級以上的劍斷裂時 fire-and-forget 呼叫（自帶錯誤吞掉）。
export async function handleLegendaryBreak(
  client: Client,
  {
    userId,
    guildId,
    weapon = LEGENDARY_SWORD,
    where,
  }: { userId: string; guildId: string; weapon?: string; where?: string },
): Promise<void> {
  if (!swordBreakerCfg.enabled) return;
  try {
    const { lifetime } = await recordBreak(client, { userId, guildId, weapon });
    const weekly = await breakCountInWindow(client, guildId, userId, currentWindow());
    await announceBreak(client, { userId, guildId, weapon, where, weekly, lifetime });
  } catch (e) {
    logger.warn(`handleLegendaryBreak: ${(e as Error).message}`);
  }
}

// ── 排行榜資料 ───────────────────────────────────────────
/** 排行榜的一列：userId + 斷劍次數 */
export interface SwordBreakRankRow {
  userId: string;
  breaks: number;
}

// 週榜：SwordBreaks 於指定視窗內 group by user。
export async function rankByWindow(
  client: Client,
  guildId: string,
  win: WeekWindow,
  limit = 10,
): Promise<SwordBreakRankRow[]> {
  if (!client.swordBreaksCollection) return [];
  return client.swordBreaksCollection
    .aggregate<SwordBreakRankRow>([
      { $match: { guild_id: guildId, broken_at: { $gte: win.start, $lt: win.end } } },
      { $group: { _id: "$user_id", breaks: { $sum: 1 } } },
      { $sort: { breaks: -1 } },
      { $limit: limit },
      { $project: { _id: 0, userId: "$_id", breaks: 1 } },
    ])
    .toArray()
    .catch(() => []);
}

// 全時榜：profile.legendary_sword_breaks 累積數。
export async function rankLifetime(
  client: Client,
  guildId: string,
  limit = 10,
): Promise<SwordBreakRankRow[]> {
  if (!client.miningProfilesCollection) return [];
  return client.miningProfilesCollection
    .find({ guildId, legendary_sword_breaks: { $gt: 0 } })
    .project<Pick<MiningProfileDoc, "userId" | "legendary_sword_breaks">>({
      userId: 1,
      legendary_sword_breaks: 1,
    })
    .sort({ legendary_sword_breaks: -1 })
    .limit(limit)
    .toArray()
    .then((docs) => docs.map((d) => ({ userId: d.userId, breaks: d.legendary_sword_breaks || 0 })))
    .catch(() => []);
}

export async function guildsWithBreaks(client: Client, win: WeekWindow): Promise<string[]> {
  if (!client.swordBreaksCollection) return [];
  return client.swordBreaksCollection
    .distinct("guild_id", { broken_at: { $gte: win.start, $lt: win.end } })
    .catch(() => []);
}

// ── 亡靈制授予 / 卸任 ────────────────────────────────────
// 授予冠軍亡靈制詛咒，效期到下個結算切點（下次週視窗結束＝下週一）。
export async function grantUndead(
  client: Client,
  {
    userId,
    guildId,
    expiresAt,
    cycleLabel,
  }: { userId: string; guildId: string; expiresAt: number; cycleLabel?: string },
): Promise<void> {
  if (!client.miningProfilesCollection) return;
  await client.miningProfilesCollection
    .updateOne(
      { userId, guildId },
      {
        $set: {
          active_undead_buff: { expires_at: expiresAt, cycle: cycleLabel, granted_at: Date.now() },
          updatedAt: new Date(),
        },
      },
      { upsert: true },
    )
    .catch((e: Error) => logger.warn(`grantUndead: ${e.message}`));
}

// 卸下同 guild 內其他人身上的亡靈制（保證同時只有一位斷劍王持有）。
export async function revokeUndeadExcept(
  client: Client,
  guildId: string,
  keepUserId: string,
): Promise<void> {
  if (!client.miningProfilesCollection) return;
  await client.miningProfilesCollection
    .updateMany(
      { guildId, userId: { $ne: keepUserId }, "active_undead_buff.expires_at": { $exists: true } },
      { $unset: { active_undead_buff: "" } },
    )
    .catch((e: Error) => logger.warn(`revokeUndeadExcept: ${e.message}`));
}
