import { DateTime } from "luxon";
import { festival } from "../../config";
import type { NianActionDoc, NianNightDoc, NianNightResult } from "../../types/db";
import { parseLocal } from "./clock";

const cfg = festival.nian;
const GATES = cfg.gates.map((g) => g.key);
const ITEMS = cfg.items.map((i) => i.key);

export type Rng = () => number;
const pick = <T>(list: readonly T[], rng: Rng): T => list[Math.floor(rng() * list.length)];

export function shuffle<T>(list: readonly T[], rng: Rng): T[] {
  const out = [...list];
  for (let i = out.length - 1; i > 0; i -= 1) {
    const j = Math.floor(rng() * (i + 1));
    [out[i], out[j]] = [out[j], out[i]];
  }
  return out;
}

// ── 時間 ───────────────────────────────────────────────
export interface NightWindow {
  night: number;
  startMs: number;
  bulletinMs: number;
  lockMs: number;
  endMs: number;
}

export const isFinalNight = (night: number) => night === cfg.nights;

export function nightWindow(night: number): NightWindow {
  const day = DateTime.fromISO(cfg.firstNight, { zone: festival.timezone }).plus({ days: night - 1 });
  const at = (d: DateTime, hour: number) => d.set({ hour }).toMillis();
  const endMs = at(day, cfg.settleHour);
  return {
    night,
    startMs: night === 1 ? parseLocal(cfg.openAt) : at(day.minus({ days: 1 }), cfg.settleHour),
    bulletinMs: at(day, cfg.bulletinHour),
    lockMs: endMs - cfg.lockMinutesBefore * 60_000,
    endMs,
  };
}

export function nightAt(ms: number): NightWindow | null {
  for (let n = 1; n <= cfg.nights; n += 1) {
    const w = nightWindow(n);
    if (ms >= w.startMs && ms < w.endMs) return w;
  }
  return null;
}

// ── 線索 ───────────────────────────────────────────────
// 線索是一句排除句，存成 id：`gate:east`（不走東門）、`item:paper`（不怕紅紙）、
// 最後一晚 `east:paper`（東門那隻不怕紅紙）。

export function allStatements(night: number): string[] {
  if (isFinalNight(night)) return GATES.flatMap((g) => ITEMS.map((i) => `${g}:${i}`));
  return [...GATES.map((g) => `gate:${g}`), ...ITEMS.map((i) => `item:${i}`)];
}

export function isTrue(statement: string, answer: Record<string, string>): boolean {
  const [left, right] = statement.split(":");
  if (left === "gate") return !(right in answer);
  if (left === "item") return !Object.values(answer).includes(right);
  return answer[left] !== right;
}

export function rollAnswer(night: number, rng: Rng = Math.random): Record<string, string> {
  if (!isFinalNight(night)) return { [pick(GATES, rng)]: pick(ITEMS, rng) };
  const items = shuffle(ITEMS, rng);
  return Object.fromEntries(GATES.map((g, i) => [g, items[i]]));
}

export function buildDeck(night: number, answer: Record<string, string>, rng: Rng = Math.random): string[] {
  const all = allStatements(night);
  const deck = all.filter((s) => isTrue(s, answer));
  if (night >= cfg.fakeFromNight) deck.push(pick(all.filter((s) => !isTrue(s, answer)), rng));
  return shuffle(deck, rng);
}

// ── 血量與結算 ─────────────────────────────────────────
export function totalHp(night: number, previous: readonly NianNightResult[]): number {
  const { first, min, max, lookbackNights } = cfg.hp;
  if (night === 1 || previous.length === 0) return first;
  const recent = previous.slice(-lookbackNights);
  const average = recent.reduce((s, r) => s + r.participants, 0) / recent.length;
  const base = Math.min(max, Math.max(min, Math.round(average)));
  const reduce = Math.min(cfg.watchReduceMax, previous[previous.length - 1].watchers);
  return Math.max(1, base - reduce);
}

export function splitHp(answer: Record<string, string>, total: number): Record<string, number> {
  const gates = Object.keys(answer);
  const base = Math.floor(total / gates.length);
  const rest = total % gates.length;
  return Object.fromEntries(gates.map((g, i) => [g, Math.max(1, base + (i < rest ? 1 : 0))]));
}

export const throwsOf = (action: Pick<NianActionDoc, "choice" | "extra">) =>
  action.choice === "attack" ? 1 + action.extra : 0;

export function resolveNight(
  night: Pick<NianNightDoc, "night" | "answer" | "gateHp">,
  actions: readonly Pick<NianActionDoc, "choice" | "aim" | "extra">[],
  granary: number,
): NianNightResult {
  const hits: Record<string, number> = Object.fromEntries(Object.keys(night.answer).map((g) => [g, 0]));
  let attackers = 0;
  let watchers = 0;
  let repairers = 0;
  for (const action of actions) {
    if (action.choice === "watch") watchers += 1;
    else if (action.choice === "repair") repairers += 1;
    else if (action.choice === "attack") {
      attackers += 1;
      const { aim } = action;
      if (aim && night.answer[aim.gate] === aim.item) hits[aim.gate] += throwsOf(action);
    }
  }

  // 第一晚保底；整晚沒人出手（例如 bot 停機）也不扣糧
  const acted = attackers + watchers + repairers;
  const guaranteed = night.night === 1;
  const heldGates = Object.keys(night.answer).filter((g) => guaranteed || hits[g] >= night.gateHp[g]);
  const held = heldGates.length > 0;
  let granaryAfter = granary;
  if (!held && acted > 0) granaryAfter -= 1;
  if (repairers >= cfg.repairNeed) granaryAfter += 1;
  granaryAfter = Math.min(cfg.granaryMax, Math.max(0, granaryAfter));

  return { participants: acted, attackers, watchers, repairers, hits, heldGates, held, granaryAfter };
}

/** 每份寶箱對應一格糧倉，最後一晚守住幾個門再加幾份 */
export function chestShares(results: readonly { night: number; result: NianNightResult }[]): number {
  if (results.length === 0) return 0;
  const last = results[results.length - 1];
  const bonus = isFinalNight(last.night) ? last.result.heldGates.length : 0;
  return last.result.granaryAfter + bonus;
}
