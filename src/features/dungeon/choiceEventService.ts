// 地下城「選擇事件」：戰後有機率出現一個帶選項的事件，玩家點選後才擲骰結算。
//
// 與 encounterService（自動結算的突發事件）互補：這裡的事件先給選項按鈕，
// 玩家做選擇 → 該選項底下依 weight 擲一個 outcome → 才套用效果。
// 例：神秘藥水 → 喝下（可能中毒扣血 / 可能回滿體力）或 收起來變賣（穩拿金幣）。
//
// 設計原則：
// - 純 config 驅動（dungeon.choiceEvents）。事件 / 選項 / 各 outcome 的機率與效果都寫在 config。
// - outcome 在「按下選項」的當下才擲（handler 呼叫 resolveOption），不預先決定、不外洩給前端。
// - 效果套用只碰 miningProfiles + 金幣，狀態（體力 / HP 上限）由呼叫端帶入的 status 提供，
//   避免和 dungeonService 互相 require 形成循環。

import type { Client } from "discord.js";
import { dungeon } from "../../config";
import { weightedRandom } from "./../mining/weightedRandom";
import grantCoins = require("../economy/grantCoins");
import { getOrCreate } from "../mining/miningProfile";
import { COIN_EMOJI } from "../../constants/coin";
import { potionTierLabel } from "./equipDurabilityView";
import type { MiningProfile } from "../../types/db";
import type { MemberLike } from "../../utils/memberRoles";
import type { PotionTier } from "./battleEngine";
import logger = require("../../utils/logger");

/** 一個 outcome 的效果（config: dungeon.choiceEvents.events[].options[].outcomes[].effect） */
export type ChoiceEffect =
  | { type: "bonus_coins" | "lose_coins"; min?: number; max?: number }
  | { type: "restore_full_stamina" }
  | { type: "restore_stamina" | "lose_stamina"; amount?: number }
  | { type: "restore_hp_full" }
  | { type: "restore_hp_pct" | "lose_hp_pct"; pct?: number }
  | { type: "gift_hp_potion" | "gift_stamina_potion"; tier?: string; qty?: number }
  | { type: "nothing" };

interface ChoiceOutcome {
  weight?: number;
  effect?: ChoiceEffect;
  text?: string;
}

interface ChoiceOption {
  id: string;
  label: string;
  emoji?: string;
  outcomes?: ChoiceOutcome[];
}

interface ChoiceEventDef {
  id: string;
  name: string;
  emoji?: string;
  text?: string;
  weight?: number;
  options?: ChoiceOption[];
}

/** 給前端顯示用的精簡事件（刻意不含 outcomes，避免洩漏機率） */
export interface ChoiceEventView {
  id: string;
  emoji: string;
  name: string;
  text: string;
  options: { id: string; label: string; emoji: string }[];
}

/** 呼叫端（handler）先用 getDungeonStatus 取得並帶入，避免循環 require */
export interface ChoiceStatus {
  stamina?: number | null;
  staminaMax?: number | null;
  hp?: number | null;
  hpMax?: number | null;
  profile?: MiningProfile | null;
}

export type ResolveOptionResult =
  | {
      ok: false;
      reason: "disabled" | "unknown_event" | "unknown_option" | "no_outcome" | "apply_failed";
    }
  | {
      ok: true;
      event: { id: string; emoji: string; name: string };
      option: { id: string; label: string; emoji: string };
      outcomeText: string;
      resultLines: string[];
    };

const choiceCfg = (dungeon?.choiceEvents || {}) as { enabled?: boolean; events?: ChoiceEventDef[] };
const hpPotionDefs = (dungeon?.hpPotions || {}) as Record<string, { name?: string }>;
const staminaMaxCfg = dungeon?.staminaMax as number | undefined;

function randInt(min: number | undefined, max: number | undefined): number {
  const lo = Math.ceil(min ?? 0);
  const hi = Math.floor(max ?? lo);
  if (hi <= lo) return lo;
  return Math.floor(Math.random() * (hi - lo + 1)) + lo;
}

function clamp(v: number, lo: number, hi: number): number {
  return Math.max(lo, Math.min(hi, v));
}

export function getEvent(id: string): ChoiceEventDef | null {
  return (choiceCfg.events || []).find((e) => e.id === id) || null;
}

// 戰後嘗試抽一個選擇事件。gate（機率）由呼叫端決定要不要呼叫；這裡只負責加權挑一個。
export function pickChoiceEvent(): ChoiceEventView | null {
  const events = choiceCfg.events || [];
  if (!events.length) return null;
  const weights: Record<string, number> = {};
  for (const e of events) weights[e.id] = e.weight || 1;
  const id = weightedRandom(weights);
  const ev = events.find((e) => e.id === id);
  if (!ev) return null;
  return {
    id: ev.id,
    emoji: ev.emoji || "❓",
    name: ev.name,
    text: ev.text || "",
    options: (ev.options || []).map((o) => ({ id: o.id, label: o.label, emoji: o.emoji || "" })),
  };
}

// 依 weight 從某選項的 outcomes 擲一個。
function rollOutcome(option: ChoiceOption | null | undefined): ChoiceOutcome | null {
  const outs = option?.outcomes || [];
  if (!outs.length) return null;
  const weights: Record<string, number> = {};
  outs.forEach((o, i) => { weights[String(i)] = o.weight || 1; });
  const idx = parseInt(weightedRandom(weights) as string, 10);
  return outs[Number.isFinite(idx) ? idx : 0] || outs[0];
}

// 套用一個 outcome 的效果。status 需含 { stamina, staminaMax, hp, hpMax, profile }。
// 回傳結算摘要行（給結果面板顯示）。
async function applyEffect(
  client: Client,
  {
    userId,
    guildId,
    member,
    username,
  }: { userId: string; guildId: string; member?: MemberLike | null; username?: string },
  eff: ChoiceEffect | Record<string, never>,
  status: ChoiceStatus,
): Promise<string[]> {
  const coll = client.miningProfilesCollection;
  const lines: string[] = [];
  const e = eff as Partial<Extract<ChoiceEffect, { type: string }>> &
    { min?: number; max?: number; amount?: number; pct?: number; tier?: string; qty?: number };
  const type = e?.type || "nothing";

  if (type === "bonus_coins") {
    const amount = randInt(e.min, e.max);
    if (amount > 0) {
      await grantCoins(client, { userId, guildId, username, amount, source: "encounter", member, meta: { choice: true } });
      lines.push(`💰 +${amount.toLocaleString()} ${COIN_EMOJI}`);
    }
    return lines;
  }

  if (type === "lose_coins") {
    const amount = randInt(e.min, e.max);
    if (amount > 0) {
      await grantCoins(client, { userId, guildId, username, amount: -amount, source: "admin", member, meta: { choice: true, loss: true } });
      lines.push(`💸 -${amount.toLocaleString()} ${COIN_EMOJI}`);
    }
    return lines;
  }

  if (type === "restore_full_stamina" || type === "restore_stamina" || type === "lose_stamina") {
    const max = status.staminaMax ?? (staminaMaxCfg ?? 12);
    const cur = typeof status.stamina === "number" ? status.stamina : max;
    let next: number;
    if (type === "restore_full_stamina") next = max;
    else if (type === "restore_stamina") next = clamp(cur + (e.amount || 1), 0, max);
    else next = clamp(cur - (e.amount || 1), 0, max);
    const set: Record<string, unknown> = { stamina: next, updatedAt: new Date() };
    if (next >= max) set.stamina_updated_at = 0;
    else if (cur >= max) set.stamina_updated_at = Date.now();
    await coll.updateOne({ userId, guildId }, { $set: set });
    const diff = next - cur;
    lines.push(`🔋 體力 ${diff >= 0 ? "+" : ""}${diff}（${next}/${max}）`);
    return lines;
  }

  if (type === "restore_hp_full" || type === "restore_hp_pct" || type === "lose_hp_pct") {
    const hpMax = status.hpMax || 100;
    const profile = status.profile || (await getOrCreate(client, userId, guildId));
    const cur = typeof status.hp === "number" ? status.hp : (profile.hp_current ?? hpMax);
    let next: number;
    if (type === "restore_hp_full") next = hpMax;
    else if (type === "restore_hp_pct") next = clamp(cur + Math.ceil(hpMax * (e.pct || 0.3)), 0, hpMax);
    else next = clamp(cur - Math.ceil(hpMax * (e.pct || 0.3)), 0, hpMax);
    await coll.updateOne(
      { userId, guildId },
      { $set: { hp_current: next, hp_updated_at: next >= hpMax ? 0 : Date.now(), updatedAt: new Date() } },
    );
    const diff = next - cur;
    lines.push(`❤️ HP ${diff >= 0 ? "+" : ""}${diff}（${next}/${hpMax}）`);
    return lines;
  }

  if (type === "gift_hp_potion") {
    const tier: PotionTier = (["small", "medium", "large"] as const).includes(e.tier as PotionTier)
      ? (e.tier as PotionTier)
      : "small";
    const field = `hp_potion_${tier}`;
    const qty = Math.max(1, e.qty || 1);
    await coll.updateOne({ userId, guildId }, { $inc: { [field]: qty }, $set: { updatedAt: new Date() } });
    const name = hpPotionDefs[tier]?.name || `生命藥水（${tier}）`;
    lines.push(`💊 ${name} ×${qty}`);
    return lines;
  }

  if (type === "gift_stamina_potion") {
    const tier: PotionTier = (["small", "medium", "large"] as const).includes(e.tier as PotionTier)
      ? (e.tier as PotionTier)
      : "small";
    const field = tier === "small" ? "stamina_potion_count" : `stamina_potion_${tier}_count`;
    const qty = Math.max(1, e.qty || 1);
    await coll.updateOne({ userId, guildId }, { $inc: { [field]: qty }, $set: { updatedAt: new Date() } });
    lines.push(`🥤 體力藥水（${potionTierLabel(tier)}）×${qty}`);
    return lines;
  }

  // nothing
  return lines;
}

// 玩家點了某事件的某選項 → 擲 outcome、套效果、回傳結算。
export async function resolveOption(
  client: Client,
  {
    userId,
    guildId,
    member,
    username,
    eventId,
    optionId,
    status,
  }: {
    userId: string;
    guildId: string;
    member?: MemberLike | null;
    username?: string;
    eventId: string;
    optionId: string;
    status: ChoiceStatus;
  },
): Promise<ResolveOptionResult> {
  if (!choiceCfg.enabled) return { ok: false, reason: "disabled" };
  if (!client?.miningProfilesCollection) return { ok: false, reason: "disabled" };
  const event = getEvent(eventId);
  if (!event) return { ok: false, reason: "unknown_event" };
  const option = (event.options || []).find((o) => o.id === optionId);
  if (!option) return { ok: false, reason: "unknown_option" };

  const outcome = rollOutcome(option);
  if (!outcome) return { ok: false, reason: "no_outcome" };

  let lines: string[] = [];
  try {
    lines = await applyEffect(client, { userId, guildId, member, username }, outcome.effect || {}, status);
  } catch (e) {
    logger.warn(`選擇事件 ${eventId}/${optionId} 套用失敗：${(e as Error).message}`);
    return { ok: false, reason: "apply_failed" };
  }

  return {
    ok: true as const,
    event: { id: event.id, emoji: event.emoji || "❓", name: event.name },
    option: { id: option.id, label: option.label, emoji: option.emoji || "" },
    outcomeText: outcome.text || "",
    resultLines: lines,
  };
}
