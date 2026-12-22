// 魔王技能：戰鬥中每隔幾分鐘施放一個技能，臨時改寫當下的戰鬥規則
// （岩甲減傷、亂舞高反擊、詛咒禁會心、吸食回血）。
//
// 存來源不存結果：boss doc 只存 active_skills（{ key, started_at, expires_at, hits_at_cast }）
// 與 next_skill_at，減傷 / 反擊 / 禁會心一律由 combinedEffects() 在攻擊當下即時換算。
//
// 本模組不碰 Discord：bossEngine 會 require 它，若這裡再 require bossBoard / bossAnnouncer
// 會形成循環 require。tick / castSkill 只回傳 events，公告由呼叫端（bossScheduler、指令層）發。
//
// scfg / skillDef / castableSkills 這幾支純查 config 的函式住在 bossSkillDefs，
// bossBars 也是從那裡拿 —— 原本 bossBars 直接 require 本模組，本模組又用函式內的延遲
// require 去拿 bossBars 的反攻號角，形成循環（計畫書 §2.6 第 1 條）。這裡維持 re-export，
// 呼叫端（bossEngine / bossItems / bossAnnouncer）的寫法不用改。
import type { Client } from "discord.js";
import type { Filter } from "mongodb";
import { boss } from "../../config";
import { scfg, skillDef, castableSkills, type BossSkillDef } from "./bossSkillDefs";
import { fmt } from "./bossText";
import * as bossBars from "./bossBars";
import type { BossActiveSkill, BossEventDoc } from "../../types/db";

export { scfg, skillDef, castableSkills };

/** config: boss.finalStand.stages[] */
interface FinalStandStage {
  remainingMinutes: number;
  damageMult: number;
  label?: string;
  announcement?: string;
}

/** doc 上的一條技能，附上它在 config 裡的定義（呼叫端不用再查一次） */
export interface ActiveSkillEntry extends BossActiveSkill {
  def: BossSkillDef;
}

/** 技能 / 回血 / 決戰階段的公告事件 */
export interface BossSkillEvent {
  type: "cast" | "expire" | "break" | "regen" | "final_stand";
  key?: string;
  text: string | null;
  hint?: string | null;
}

/** 多個技能同時在場時換算出來的全場效果 */
export interface CombinedEffects {
  entries: ActiveSkillEntry[];
  damageTakenMult: number;
  counterBonus: number;
  disableCrit: boolean;
}

/** 這幾支常吃「組到一半 / 剛 $set 回來」的 doc，行為上全是 `|| 0` 保護 */
type SkillDocLike = Partial<BossEventDoc> | null | undefined;

function pickSkill(): BossSkillDef | null {
  const list = castableSkills();
  const total = list.reduce((s, d) => s + (d.weight || 0), 0);
  if (total <= 0) return null;
  let r = Math.random() * total;
  for (const d of list) {
    r -= d.weight || 0;
    if (r <= 0) return d;
  }
  return list[list.length - 1];
}

// 場上仍生效的技能（過期的不算）。def 一併帶出來，呼叫端不用再查一次 config。
export function activeSkills(bossDoc: SkillDocLike, now = Date.now()): ActiveSkillEntry[] {
  const entries = Array.isArray(bossDoc?.active_skills) ? bossDoc.active_skills : [];
  return entries
    .filter((e) => e.expires_at > now)
    .map((e) => ({ ...e, def: skillDef(e.key) }))
    .filter((e): e is ActiveSkillEntry => !!e.def);
}

// 討伐道具掛的 debuff（燃燒 / 感電）：**同一種不疊加**——同時丟兩顆燃燒彈只算一次
// （時間以最晚那筆為準），否則一個人囤幾顆就能把同一個效果疊到爆。
// 不同種類（燃燒 × 感電）照常相乘，魔王自己的技能也不受影響。
export function itemDebuffEntries(entries: ActiveSkillEntry[]): ActiveSkillEntry[] {
  const byKey = new Map<string, ActiveSkillEntry>();
  for (const e of entries) {
    if (!e.def.itemOnly) continue;
    const cur = byKey.get(e.key);
    if (!cur || e.expires_at > cur.expires_at) byKey.set(e.key, e);
  }
  return [...byKey.values()];
}

// 多個技能同時在場時：減傷相乘、反擊相加、禁會心取聯集；同一種道具 debuff 只算一次。
export function combinedEffects(bossDoc: SkillDocLike, now = Date.now()): CombinedEffects {
  const entries = activeSkills(bossDoc, now);
  let damageTakenMult = 1;
  let counterBonus = 0;
  let disableCrit = false;
  for (const e of [...entries.filter((x) => !x.def.itemOnly), ...itemDebuffEntries(entries)]) {
    if (e.def.damageTakenMult != null) damageTakenMult *= e.def.damageTakenMult;
    counterBonus += e.def.counterBonus || 0;
    if (e.def.disableCrit) disableCrit = true;
  }
  return { entries, damageTakenMult, counterBonus, disableCrit };
}

// 戰況面板 / 看板 / 攻擊結果共用的狀態行（技能 + 決戰階段）。
export function statusLines(bossDoc: SkillDocLike, now = Date.now()): string[] {
  const entries = activeSkills(bossDoc, now);
  // 同一種道具 debuff 丟第二次不另列一行，時間以最晚的那筆為準（與計算端同一份去重）。
  const shown = [...entries.filter((x) => !x.def.itemOnly), ...itemDebuffEntries(entries)];
  const lines = shown
    .filter((e) => e.def.statusLabel)
    .map((e) => `${e.def.statusLabel} · <t:${Math.floor(e.expires_at / 1000)}:R> 結束`);
  const stage = finalStandStage(bossDoc, now);
  if (stage?.label) lines.push(stage.label);
  const rally = bossBars.rallyLabel(bossDoc);
  if (rally) lines.push(rally);
  return lines;
}

// 決戰階段：限時場剩下越少時間，全場傷害倍率越高。
// 這既是收尾的戲劇性，也是難度校準的保險——就算血量估高了，最後 20 分鐘的輸出效率會補回來。
// 招喚場（ends_at = null）沒有時限，自然不吃這個。
export function finalStandStage(
  bossDoc: SkillDocLike,
  now = Date.now(),
): FinalStandStage | null {
  const cfg = (boss?.finalStand || {}) as { enabled?: boolean; stages?: FinalStandStage[] };
  if (!cfg.enabled || bossDoc?.ends_at == null) return null;
  const remainMin = (bossDoc.ends_at - now) / 60000;
  const stages = Array.isArray(cfg.stages) ? cfg.stages : [];
  let best: FinalStandStage | null = null;
  for (const s of stages) {
    if (remainMin > s.remainingMinutes) continue;
    if (!best || s.remainingMinutes < best.remainingMinutes) best = s;
  }
  return best;
}

export function finalStandMult(bossDoc: SkillDocLike, now = Date.now()): number {
  return finalStandStage(bossDoc, now)?.damageMult ?? 1;
}

// 反攻號角的算法住在 bossBars（存來源：bars_broken）。這裡只是轉手，讓呼叫端
// 不用知道它在哪一支 —— bossEngine 歷來都是從 bossSkills 拿。
export const rallyEnabled = bossBars.rallyEnabled;
export const rallyCount = bossBars.rallyCount;
export const rallyBonus = bossBars.rallyBonus;

function castEvent(
  bossDoc: Partial<BossEventDoc>,
  def: BossSkillDef,
  extra: { heal?: number } = {},
): BossSkillEvent {
  const vars = {
    name: bossDoc.name || "",
    min: Math.round((def.durationSec || 0) / 60),
    sec: def.durationSec || 0,
    breakHits: def.breakHits || 0,
    heal: (extra.heal || 0).toLocaleString(),
  };
  return {
    type: "cast",
    key: def.key,
    text: fmt(def.castMessage, vars),
    hint: fmt(def.castHint, vars),
  };
}

function nextCastAt(now = Date.now()): number {
  const interval = (scfg().intervalMinutes ?? 6) * 60000;
  const jitter = (scfg().intervalJitterMinutes ?? 0) * 60000;
  return now + interval + Math.round((Math.random() * 2 - 1) * jitter);
}

// 出場時排第一次施放。spawnBoss 直接把回傳值寫進 doc。
export function initialState(
  now = Date.now(),
): { active_skills: BossActiveSkill[]; next_skill_at: number | null } {
  if (!scfg().enabled) return { active_skills: [], next_skill_at: null };
  return {
    active_skills: [],
    next_skill_at: now + (scfg().firstCastAfterMin ?? 4) * 60000,
  };
}

// 回血一律走 aggregation pipeline 的 $min，讓「加血」與「不超過上限」在同一個原子更新裡完成。
// 上限＝max_hp − 已打爆條數 × 每條血量：已打爆的血條是保底進度，回血補不回去。
async function healBoss(
  client: Client,
  bossId: string,
  amount: number,
): Promise<BossEventDoc | null> {
  if (amount <= 0) return null;
  const perBar = { $divide: ["$max_hp", { $max: [1, { $ifNull: ["$bars_total", 1] }] }] };
  const cap = { $subtract: ["$max_hp", { $multiply: [{ $ifNull: ["$bars_broken", 0] }, perBar] }] };
  const res = await client.bossEventsCollection.findOneAndUpdate(
    { boss_id: bossId, status: "active" },
    [
      {
        $set: {
          current_hp: { $round: [{ $min: [cap, { $add: ["$current_hp", amount] }] }, 0] },
          updatedAt: "$$NOW",
        },
      },
    ],
    { returnDocument: "after" },
  );
  return (res as { value?: BossEventDoc })?.value || (res as BossEventDoc | null) || null;
}

async function castSkill(
  client: Client,
  bossDoc: BossEventDoc,
  now = Date.now(),
): Promise<{ events: BossSkillEvent[]; boss: BossEventDoc | null } | null> {
  const def = pickSkill();
  if (!def) return null;

  // 原子搶施放權：只有 next_skill_at 還是舊值的那一次 tick 會真的施放。
  const claim = await client.bossEventsCollection.findOneAndUpdate(
    { boss_id: bossDoc.boss_id, status: "active", next_skill_at: bossDoc.next_skill_at },
    { $set: { next_skill_at: nextCastAt(now) } },
  );
  if (!((claim as { value?: BossEventDoc })?.value || claim)) return null;

  if ((def.healPct ?? 0) > 0) {
    const before = bossDoc.current_hp ?? 0;
    const amount = Math.round((bossDoc.max_hp || 0) * ((def.healPct ?? 0) / 100));
    const after = await healBoss(client, bossDoc.boss_id, amount);
    const healed = after ? Math.max(0, (after.current_hp ?? before) - before) : 0;
    if (healed <= 0) return null;
    return { events: [castEvent(bossDoc, def, { heal: healed })], boss: after };
  }

  const entry: BossActiveSkill = {
    key: def.key,
    started_at: now,
    expires_at: now + (def.durationSec ?? 60) * 1000,
    hits_at_cast: bossDoc.hits_taken || 0,
  };
  const res = await client.bossEventsCollection.findOneAndUpdate(
    { boss_id: bossDoc.boss_id, status: "active" },
    { $push: { active_skills: entry }, $set: { updatedAt: new Date() } },
    { returnDocument: "after" },
  );
  return {
    events: [castEvent(bossDoc, def)],
    boss: (res as { value?: BossEventDoc })?.value || (res as BossEventDoc | null),
  };
}

// 過期技能的收尾公告。$pull 有改到才發，避免兩個 tick 各報一次。
async function expireSkills(
  client: Client,
  bossDoc: BossEventDoc,
  now = Date.now(),
): Promise<BossSkillEvent[]> {
  const entries = Array.isArray(bossDoc.active_skills) ? bossDoc.active_skills : [];
  const events: BossSkillEvent[] = [];
  for (const e of entries) {
    if (e.expires_at > now) continue;
    const res = await client.bossEventsCollection.updateOne(
      { boss_id: bossDoc.boss_id, "active_skills.started_at": e.started_at, "active_skills.key": e.key },
      { $pull: { active_skills: { key: e.key, started_at: e.started_at } } },
    );
    if (res.modifiedCount !== 1) continue;
    const def = skillDef(e.key);
    if (def?.expireMessage) {
      events.push({ type: "expire", key: e.key, text: fmt(def.expireMessage, { name: bossDoc.name }) });
    }
  }
  return events;
}

// 脫戰回血：太久沒人出手就回血，逼玩家維持輸出而不是放著慢慢磨。
// 但整場最多回 maxTriggers 次——沒人打的場次（人湊不齊、深夜的召喚場）不該無限回血，
// 那只會把一場打不完的戰鬥變成永遠打不完。次數存在 doc 的 idle_regen_count。
async function idleRegen(
  client: Client,
  bossDoc: BossEventDoc,
  now = Date.now(),
): Promise<{ events: BossSkillEvent[]; boss: BossEventDoc | null } | null> {
  const cfg = (boss?.idleRegen || {}) as {
    enabled?: boolean;
    idleMinutes?: number;
    healPctPerMinute?: number;
    maxTriggers?: number;
    message?: string;
    hint?: string;
    lastHint?: string;
  };
  if (!cfg.enabled) return null;
  const idleMs = (cfg.idleMinutes ?? 3) * 60000;
  const last = bossDoc.last_hit_at || bossDoc.started_at || now;
  if (now - last < idleMs) return null;
  if ((bossDoc.current_hp ?? 0) >= bossBars.healCap(bossDoc)) return null;

  const max = cfg.maxTriggers ?? 0;
  const count = bossDoc.idle_regen_count || 0;
  if (max > 0 && count >= max) return null;

  // 先原子搶下這一次的回血額度，再真的加血：兩個 tick 同時跑也只有一個算數。
  if (max > 0) {
    const claim = await client.bossEventsCollection.findOneAndUpdate(
      {
        boss_id: bossDoc.boss_id,
        status: "active",
        // 舊 doc 沒有 idle_regen_count 這個欄位，所以 0 要連 null 一起比。
        idle_regen_count: { $in: count === 0 ? [0, null] : [count] } as Filter<BossEventDoc>["idle_regen_count"],
      },
      { $set: { idle_regen_count: count + 1 } },
    );
    if (!((claim as { value?: BossEventDoc })?.value || claim)) return null;
  }

  const before = bossDoc.current_hp ?? 0;
  const amount = Math.round((bossDoc.max_hp || 0) * ((cfg.healPctPerMinute ?? 1) / 100));
  const after = await healBoss(client, bossDoc.boss_id, amount);
  const healed = after ? Math.max(0, (after.current_hp ?? before) - before) : 0;
  if (healed <= 0) return null;
  const used = count + 1;
  return {
    events: [{
      type: "regen",
      text: fmt(cfg.message, { name: bossDoc.name, heal: healed.toLocaleString(), count: used, max }),
      hint: (max > 0 && used >= max ? cfg.lastHint : cfg.hint) || null,
    }],
    boss: after,
  };
}

// 每分鐘由 bossScheduler 呼叫：收過期技能 → 脫戰回血 → 到點施放新技能。
// 回傳 { events, boss }，公告由呼叫端負責發。
// 進入新的決戰階段時報一次。用 doc 上的 final_stand_stage 當去重條件（原子換值才發公告）。
async function announceFinalStand(
  client: Client,
  bossDoc: BossEventDoc,
  now: number,
): Promise<BossSkillEvent | null> {
  const stage = finalStandStage(bossDoc, now);
  if (!stage || bossDoc.final_stand_stage === stage.remainingMinutes) return null;
  const res = await client.bossEventsCollection.updateOne(
    { boss_id: bossDoc.boss_id, status: "active", final_stand_stage: { $ne: stage.remainingMinutes } },
    { $set: { final_stand_stage: stage.remainingMinutes } },
  );
  if (res.modifiedCount !== 1) return null;
  return { type: "final_stand", text: stage.announcement ?? null };
}

export async function tick(
  client: Client,
  bossDoc: BossEventDoc,
  now = Date.now(),
): Promise<{ events: BossSkillEvent[]; boss: BossEventDoc }> {
  const events: BossSkillEvent[] = [];
  let current = bossDoc;

  const fs = await announceFinalStand(client, current, now);
  if (fs) events.push(fs);

  events.push(...(await expireSkills(client, current, now)));

  const regen = await idleRegen(client, current, now);
  if (regen) {
    events.push(...regen.events);
    current = regen.boss || current;
  }

  if (scfg().enabled && current.next_skill_at && now >= current.next_skill_at) {
    const cast = await castSkill(client, { ...current, next_skill_at: bossDoc.next_skill_at }, now);
    if (cast) {
      events.push(...cast.events);
      current = cast.boss || current;
    }
  }

  return { events, boss: current };
}

// 岩甲類技能的「合力打碎」：施放後全場再累積 breakHits 次出手就提前解除。
// 用 boss doc 既有的 hits_taken 當計數器，不另外開欄位（每刀都會 $inc，天生原子）。
export function pendingBreak(bossDoc: SkillDocLike, now = Date.now()): ActiveSkillEntry | null {
  return activeSkills(bossDoc, now).find(
    (e) =>
      (e.def.breakHits ?? 0) > 0 &&
      (bossDoc?.hits_taken || 0) - (e.hits_at_cast || 0) >= (e.def.breakHits ?? 0),
  ) || null;
}

// 打碎技能。只有原子 $pull 真的改到的那一刀算「打碎的人」，回傳公告文字。
export async function breakSkill(
  client: Client,
  bossDoc: BossEventDoc,
  entry: ActiveSkillEntry,
): Promise<BossSkillEvent | null> {
  const res = await client.bossEventsCollection.updateOne(
    { boss_id: bossDoc.boss_id, "active_skills.started_at": entry.started_at, "active_skills.key": entry.key },
    { $pull: { active_skills: { key: entry.key, started_at: entry.started_at } } },
  );
  if (res.modifiedCount !== 1) return null;
  return {
    type: "break",
    key: entry.key,
    text: fmt(entry.def.breakMessage, { name: bossDoc.name }),
  };
}
