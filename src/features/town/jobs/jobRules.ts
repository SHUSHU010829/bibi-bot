// 職業、天賦與經驗的純規則。不碰資料庫，方便測試。
import { town } from "../../../config";
import type { JobKey, TownProfileDoc } from "../../../types/db";

export const cfg = () => town.jobs;
export const perks = () => town.jobs.perks;

const p = town.jobs.perks;
const pct = (v: number) => `${Math.round(v * 100)}%`;

export const JOBS: Record<JobKey, { name: string; emoji: string; can: string }> = {
  artisan: { name: "工匠", emoji: "🔨", can: `代修超上限 +${pct(p.artisanRepairBonusPct)}，能做遠征工具` },
  chef: { name: "廚師", emoji: "🍳", can: "能做遠征便當" },
  adventurer: { name: "冒險者", emoji: "🗺️", can: `稀有素材機率 ×${p.adventurerRareMult}` },
  merchant: { name: "行商", emoji: "🧳", can: "招到護衛的商隊退出發費、發委託免手續費、看得到下週熱區" },
};

export const JOB_KEYS = Object.keys(JOBS) as JobKey[];

export interface Talent {
  id: string;
  job: JobKey;
  tier: 5 | 10;
  name: string;
  desc: string;
}

const t = (job: JobKey, tier: 5 | 10, id: string, name: string, desc: string): Talent => ({ job, tier, id, name, desc });

export const TALENTS: Talent[] = [
  t("artisan", 5, "thrifty_repair", "省料", `代修材料少用 ${pct(p.thriftyRepairDiscount)}`),
  t("artisan", 5, "sharpen", "開刃", `你修好的人，接下來 ${p.sharpenTrips} 趟出勤收穫 +${pct(p.sharpenYield)}`),
  t("artisan", 10, "deft", "巧手", "遠征工具一次做 2 個"),
  t("artisan", 10, "solid", "固化", `代修超上限提高到 +${pct(p.solidRepairBonusPct)}`),
  t("chef", 5, "big_pot", "大鍋菜", `便當一次做 ${town.jobs.craft.bigPotYield} 個`),
  t("chef", 5, "private_dish", "私房菜", `改做加強版便當（怪弱 ${pct(town.expedition.food.fine)}）`),
  t("chef", 10, "saver", "省食材", `做便當的魚少用 ${pct(p.thriftyFishDiscount)}`),
  t("chef", 10, "prep", "常備菜", "每天多做 1 次"),
  t("adventurer", 5, "hunter", "獵王", `打 mini-BOSS 和遠征時怪弱 ${pct(p.hunterEase)}`),
  t("adventurer", 5, "explorer", "探秘", `地城和遠征收穫 +${pct(p.explorerYield)}`),
  t("adventurer", 10, "guide", "嚮導", "你參加的遠征，全隊看得到所有路況"),
  t("adventurer", 10, "seeker", "尋寶", `稀有素材機率改為 ×${p.seekerRareMult}`),
  t("merchant", 5, "big_cargo", "大商隊", `商隊貨款上限 ${p.bigCargo.toLocaleString()}`),
  t("merchant", 5, "smuggle", "密運", "商隊公告不顯示貨款"),
  t("merchant", 10, "veteran", "老行商", `商隊每週利潤上限 ${p.veteranEarnCap.toLocaleString()}`),
  t("merchant", 10, "generous", "厚酬", `你的商隊護衛酬勞 +${pct(p.generousPay)}（鎮上出）`),
];

export const talentById = (id: string) => TALENTS.find((x) => x.id === id);

export const xpToNext = (level: number) => cfg().xpBase + cfg().xpStep * (level - 1);

export function xpForLevel(level: number): number {
  let total = 0;
  for (let l = 1; l < level; l += 1) total += xpToNext(l);
  return total;
}

export function levelFromXp(xp: number): { level: number; into: number; need: number } {
  let level = 1;
  let rest = xp;
  while (level < cfg().maxLevel && rest >= xpToNext(level)) {
    rest -= xpToNext(level);
    level += 1;
  }
  return { level, into: rest, need: level >= cfg().maxLevel ? 0 : xpToNext(level) };
}

export function startingLevel(job: JobKey, lifetimeCount: number): number {
  return Math.min(cfg().startMaxLevel, 1 + Math.floor(lifetimeCount / cfg().startPer[job]));
}

/** 現在可以挑的天賦。Lv5、Lv10 各二選一，Lv15 再從沒選的裡面拿一個。 */
export function availableTalents(job: JobKey, level: number, chosen: string[]): Talent[] {
  const mine = TALENTS.filter((x) => x.job === job);
  for (const tier of [5, 10] as const) {
    const pair = mine.filter((x) => x.tier === tier);
    if (level >= tier && !pair.some((x) => chosen.includes(x.id))) return pair;
  }
  if (level >= 15 && chosen.length < 3) return mine.filter((x) => !chosen.includes(x.id));
  return [];
}

export interface JobState {
  job: JobKey | null;
  level: number;
  talents: string[];
}

export function jobState(profile: Pick<TownProfileDoc, "job" | "jobs"> | null | undefined): JobState {
  const job = cfg().enabled ? profile?.job ?? null : null;
  const record = job ? profile?.jobs?.[job] : undefined;
  return { job, level: levelFromXp(record?.xp ?? 0).level, talents: record?.talents ?? [] };
}

export const hasTalent = (state: JobState, id: string) =>
  state.talents.includes(id) && talentById(id)?.job === state.job;

export function rareMultOf(state: JobState): number {
  if (state.job !== "adventurer") return 1;
  return hasTalent(state, "seeker") ? perks().seekerRareMult : perks().adventurerRareMult;
}

export function repairBonusOf(state: JobState): number {
  if (state.job !== "artisan") return town.commission.repairBonusPct;
  return hasTalent(state, "solid") ? perks().solidRepairBonusPct : perks().artisanRepairBonusPct;
}
