// 鎮口怪事的規則：什麼時候開、抽哪一題、每個人拿多少。全是純函式。
import { DateTime } from "luxon";
import { townGate } from "../../../config";
import type { GateEventDoc } from "../../../types/db";

export const cfg = () => townGate;

export type SceneKey = keyof typeof townGate.scenes;

export interface SceneDef {
  name: string;
  emoji: string;
  intro: string;
  rule: string;
  options?: { label: string; emoji: string }[];
  range?: { min: number; max: number };
  results: Record<string, string | undefined>;
}

export const sceneDef = (key: string): SceneDef => cfg().scenes[key as SceneKey];
export const SCENE_KEYS = Object.keys(townGate.scenes) as SceneKey[];

export type Choice = [userId: string, value: number];

export interface Outcome {
  /** 每個參加者拿到的逼幣 */
  rewards: Map<string, number>;
  story: string;
}

const local = (now: number) => DateTime.fromMillis(now).setZone(cfg().timezone);

/** 現在該不該開一場；該開就回傳日期與截止時間 */
export function openingSlot(now: number, quiet: boolean): { day: string; closesAt: Date } | null {
  const at = local(now);
  const day = at.toISODate() as string;
  if (!cfg().weekdays.includes(at.weekday) || (quiet && at.weekday !== cfg().quietWeekday)) return null;
  if (cfg().pauses.some((p) => day >= p.from && day <= p.to)) return null;
  const opensAt = at.startOf("day").set({ hour: cfg().openHour });
  // 機器人剛好在重啟的話，晚一點補開
  if (at < opensAt || at >= opensAt.plus({ minutes: cfg().openGraceMinutes })) return null;
  return { day, closesAt: at.startOf("day").set({ hour: cfg().closeHour }).toJSDate() };
}

/** 連續幾場都很少人，改成一週一次；之後有一場人夠多就恢復 */
export function isQuiet(recent: Pick<GateEventDoc, "choices">[]): boolean {
  const last = recent.slice(0, cfg().quietRounds);
  return last.length === cfg().quietRounds && last.every((e) => Object.keys(e.choices).length < cfg().quietBelow);
}

/** recent 由新到舊 */
export function pickScene(recent: Pick<GateEventDoc, "scene" | "created_at">[], now: number, random = Math.random): SceneKey {
  const since = now - cfg().noRepeatDays * 86400000;
  const used = new Set(recent.filter((e) => e.created_at.getTime() > since).map((e) => e.scene));
  const fresh = SCENE_KEYS.filter((key) => !used.has(key));
  const pool = fresh.length ? fresh : SCENE_KEYS.filter((key) => key !== recent[0]?.scene);
  return pool[Math.floor(random() * pool.length)];
}

const fill = (template: string, vars: Record<string, string | number>) =>
  template.replace(/\{(\w+)\}/g, (_, key: string) => String(vars[key]));

const mention = (id: string) => `<@${id}>`;

type Settled = [result: string, vars: Record<string, string | number>, reward: (choice: Choice) => number];

const countOf = (choices: Choice[], value: number) => choices.filter(([, v]) => v === value).length;

const SETTLE: Record<SceneKey, (choices: Choice[], base: number) => Settled> = {
  cart(choices, base) {
    const [lift, grab, guard] = [0, 1, 2].map((v) => countOf(choices, v));
    if (!lift) return ["nobody", {}, () => base];
    const greedy = grab > choices.length / 2;
    const share = cfg().scenes.cart.share * (greedy || !guard ? 0.5 : 1);
    return [greedy ? "halved_greedy" : guard ? "ok" : "halved_guard", {}, ([, v]) => base + share * (v === 1 ? 2 : 1)];
  },
  fork(choices, base) {
    const { win, tie, options } = cfg().scenes.fork;
    const [left, right] = [countOf(choices, 0), countOf(choices, 1)];
    if (!left || !right) return ["empty", {}, () => base];
    if (left === right) return ["tie", {}, () => tie];
    const side = left < right ? 0 : 1;
    return ["ok", { side: options[side].label }, ([, v]) => (v === side ? win : base)];
  },
  number(choices, base) {
    const winners = choices.map(([, v]) => v).filter((v) => countOf(choices, v) === 1).sort((a, b) => a - b);
    const { prizes } = cfg().scenes.number;
    if (!winners.length) return ["nobody", {}, () => base];
    return ["ok", { number: winners[0] }, ([, v]) => prizes[winners.indexOf(v)] ?? base];
  },
  meeting(choices, base) {
    const { win, options } = cfg().scenes.meeting;
    const counts = options.map((_, v) => countOf(choices, v));
    const most = Math.max(...counts);
    const tie = counts.filter((n) => n === most).length > 1;
    return [tie ? "tie" : "ok", { side: options[counts.indexOf(most)].label }, ([, v]) => (counts[v] === most ? win : base)];
  },
  pie(choices, base) {
    const { win, shared } = cfg().scenes.pie;
    const grabbers = choices.filter(([, v]) => v === 1);
    if (!grabbers.length) return ["nobody", {}, () => shared];
    if (grabbers.length === 1) return ["one", { winner: mention(grabbers[0][0]) }, ([, v]) => (v === 1 ? win : base)];
    return ["many", { count: grabbers.length }, () => base];
  },
  pair(choices, base) {
    const { win, options } = cfg().scenes.pair;
    const pairs = options.map((_, v) => v).filter((v) => countOf(choices, v) === 2);
    if (!pairs.length) return ["nobody", {}, () => base];
    return ["ok", { pairs: pairs.map((v) => options[v].label).join("和") }, ([, v]) => (pairs.includes(v) ? win : base)];
  },
  watch(choices, base) {
    const { needRatio, guard, sleeper, options } = cfg().scenes.watch;
    const need = Math.ceil(choices.length * needRatio);
    const short = [0, 1].filter((v) => countOf(choices, v) < need);
    if (short.length) return ["fail", { side: short.map((v) => options[v].label).join("和") }, () => base];
    return ["ok", {}, ([, v]) => (v === 2 ? sleeper : guard)];
  },
  average(choices, base) {
    const { win, crowdOver, crowdWin } = cfg().scenes.average;
    const average = choices.reduce((sum, [, v]) => sum + v, 0) / choices.length;
    const target = (average * 2) / 3;
    const best = Math.min(...choices.map(([, v]) => Math.abs(v - target)));
    // 浮點誤差不能讓同距離的人一個贏一個輸
    const won = (v: number) => Math.abs(v - target) - best < 1e-9;
    const prize = choices.filter(([, v]) => won(v)).length > crowdOver ? crowdWin : win;
    return ["ok", { average: average.toFixed(1), target: target.toFixed(1) }, ([, v]) => (won(v) ? prize : base)];
  },
};

export function settleScene(scene: string, choices: Choice[]): Outcome {
  const base = cfg().baseReward;
  if (choices.length < 2) {
    return { rewards: new Map(choices.map(([id]) => [id, base])), story: choices.length ? cfg().alone : cfg().empty };
  }
  const [result, vars, reward] = SETTLE[scene as SceneKey](choices, base);
  return {
    rewards: new Map(choices.map((c) => [c[0], reward(c)])),
    story: fill(sceneDef(scene).results[result]!, vars),
  };
}

/** 填的數字；格式或範圍不對回傳 null */
export function parseNumber(scene: string, raw: string): number | null {
  const { min, max } = sceneDef(scene).range!;
  const value = raw.normalize("NFKC").trim();
  if (!/^\d+$/.test(value)) return null;
  const n = Number(value);
  return n >= min && n <= max ? n : null;
}

export const choiceLabel = (scene: string, value: number): string => {
  const option = sceneDef(scene).options?.[value];
  return option ? `${option.emoji} ${option.label}` : `${value}`;
};
