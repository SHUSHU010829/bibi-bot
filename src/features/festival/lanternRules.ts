import { DateTime } from "luxon";
import OpenCC = require("opencc-js");
import { festival } from "../../config";
import type { LanternRiddleDoc } from "../../types/db";
import { parseLocal } from "./clock";

const cfg = festival.lantern;
const toTraditional = OpenCC.Converter({ from: "cn", to: "tw" });

/** 比對用：全形、大小寫、簡繁、空白與標點的差異都不算錯 */
export function normalizeAnswer(raw: string): string {
  return toTraditional(raw.normalize("NFKC"))
    .toLowerCase()
    .replace(/[\s\p{P}\p{S}]/gu, "");
}

export function parseAnswers(raw: string): string[] {
  const seen = new Set<string>();
  return raw
    .split(/[、,，;；\n]/)
    .map((a) => a.trim())
    .filter((a) => {
      const key = normalizeAnswer(a);
      if (!key || seen.has(key)) return false;
      seen.add(key);
      return true;
    });
}

const LINK = /[a-z][a-z\d+.-]*:\/\/|www\.|discord(?:app)?\.(?:gg|com)|\b[a-z\d-]+\.(?:com|net|org|gg|io|me|cc|tw|cn|xyz|app|dev|link|shop|site|top)\b/i;
/** 題目和謎底都會貼到公告頻道，不能變成貼廣告或邀請連結的地方 */
export const hasLink = (raw: string) => LINK.test(raw.normalize("NFKC"));

export const isCorrect = (guess: string, answers: readonly string[]) => {
  const key = normalizeAnswer(guess);
  return key !== "" && answers.some((a) => normalizeAnswer(a) === key);
};

export const isOpenPeriod = (ms: number) => ms >= parseLocal(cfg.openAt) && ms < parseLocal(cfg.endAt);
export const canHang = (ms: number) => ms >= parseLocal(cfg.openAt) && ms < parseLocal(cfg.hangUntil);
export const closesAt = (ms: number) => Math.min(ms + cfg.openHours * 3_600_000, parseLocal(cfg.endAt));

export const isBonusDay = (ms: number) =>
  DateTime.fromMillis(ms, { zone: festival.timezone }).toISODate() === cfg.bonusDay.date;

/** 平常最多 2 盞；情人節當天可以再多掛 1 盞 */
export const hangLimit = (ms: number) => cfg.maxPerUser + (isBonusDay(ms) ? cfg.bonusDay.extra : 0);

export type ScoredLantern = Pick<LanternRiddleDoc, "authorId" | "guesses" | "solvedBy" | "status">;

/** 猜中的人平分固定的分數，單人有上限，所以私下給答案只會稀釋自己 */
export function solverShare(lantern: ScoredLantern): number {
  const solvers = lantern.solvedBy.length;
  if (solvers === 0) return 0;
  return Math.floor(cfg.pool * Math.min(cfg.singleShareMax, 1 / solvers));
}

/** 約一半的人猜中時最高，全中或全不中都是 0 */
export function authorScore(lantern: ScoredLantern): number {
  const answerers = Object.keys(lantern.guesses).length;
  if (!lantern.authorId || answerers < cfg.authorMinAnswerers) return 0;
  const ratio = lantern.solvedBy.length / answerers;
  return Math.round(cfg.authorMax * (1 - Math.abs(2 * ratio - 1)));
}

export interface LanternRank {
  userId: string;
  total: number;
  solved: number;
}

/** 同分同名次 */
export const placeOf = (ranks: readonly LanternRank[], total: number) => ranks.filter((r) => r.total > total).length + 1;

/** 只算已經公開答案的燈謎，分數才不會洩漏還開著的題目有幾個人猜中 */
export function rank(lanterns: readonly ScoredLantern[]): LanternRank[] {
  const solving = new Map<string, { points: number; solved: number }>();
  const authoring = new Map<string, number>();
  for (const lantern of lanterns) {
    if (lantern.status !== "closed") continue;
    const share = solverShare(lantern);
    for (const userId of lantern.solvedBy) {
      const prev = solving.get(userId) ?? { points: 0, solved: 0 };
      solving.set(userId, { points: prev.points + share, solved: prev.solved + 1 });
    }
    const score = authorScore(lantern);
    if (lantern.authorId && score > 0) {
      authoring.set(lantern.authorId, (authoring.get(lantern.authorId) ?? 0) + score);
    }
  }
  return [...new Set([...solving.keys(), ...authoring.keys()])]
    .map((userId) => {
      const { points = 0, solved = 0 } = solving.get(userId) ?? {};
      return { userId, solved, total: points + Math.min(cfg.authorCap, authoring.get(userId) ?? 0) };
    })
    .sort((a, b) => b.total - a.total || b.solved - a.solved || a.userId.localeCompare(b.userId));
}
