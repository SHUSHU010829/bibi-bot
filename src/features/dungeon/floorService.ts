// Phase H+ 樓層 / 副本主題解鎖檢查與查詢
//
// 純函式（不碰 DB）：輸入「玩家 profile + level」+ config，輸出「可以走哪些主題 / 樓層 / 為什麼鎖」。
// 命令層用這個產 select menu，戰鬥前用 isFloorUnlocked() 二次驗證。

import { dungeon } from "../../config";
import type { MiningProfile, MiningProfileDoc } from "../../types/db";

/** 主題的解鎖條件（config: dungeon.themes[].unlock） */
export interface ThemeUnlockReq {
  level?: number;
  /** 前置主題 → 需通關的樓層 */
  prereqFloor?: Record<string, number>;
  prereqClears?: number;
}

/** 副本主題（config: dungeon.themes[]） */
export interface ThemeDef {
  id: string;
  name: string;
  emoji?: string;
  unlock?: ThemeUnlockReq | null;
}

/** 樓層定義（config: dungeon.floors[]） */
export interface FloorDef {
  floor: number;
  name: string;
  emoji?: string;
  unlockLevel?: number;
  prereqClears?: { floor: number; count?: number };
  staminaCost?: number;
  weaponDurabilityCost?: number;
  monsterHpRange?: number[];
  monsterAtkRange?: number[];
  expectedTurns?: number[];
  rewardMultiplier?: number;
  clearReward?: number;
  encounterRatePct?: number;
  monsterPool?: string[];
  petExp?: number;
  miniBossUnlock?: { floor: number; clears?: number; rechargeClears?: number };
}

/** mini-BOSS 定義（config: dungeon.miniBosses[theme] 與其 variants[]） */
export interface MiniBossDef {
  id: string;
  name: string;
  emoji?: string;
  hp: number;
  atk: number;
  staminaCost?: number;
  weaponDurabilityCost?: number;
  clearReward?: number;
  petExp?: number;
  phase2HpRatio?: number;
  phase2AtkMult?: number;
  armorTurns?: number;
  paralyzeChance?: number;
}

interface MiniBossConfigEntry extends MiniBossDef {
  variants?: Partial<MiniBossDef>[];
}

export type ThemeUnlockState =
  | { unlocked: true; theme: ThemeDef }
  | { unlocked: false; reason: "unknown_theme" }
  | {
      unlocked: false;
      reason: "level";
      theme: ThemeDef;
      requirement: ThemeUnlockReq;
      progress: { level: number };
    }
  | {
      unlocked: false;
      reason: "prereq_clears";
      theme: ThemeDef;
      requirement: ThemeUnlockReq;
      progress: { preTheme: string; preFloor: number; cleared: number };
    };

export type FloorUnlockState =
  | { unlocked: true; floor: FloorDef }
  | { unlocked: false; reason: "theme_locked"; themeState: ThemeUnlockState }
  | { unlocked: false; reason: "unknown_floor" }
  | {
      unlocked: false;
      reason: "level";
      floor: FloorDef;
      requirement: { level: number | undefined };
      progress: { level: number };
    }
  | {
      unlocked: false;
      reason: "prereq_clears";
      floor: FloorDef;
      requirement: { floor: number; count?: number };
      progress: { theme: string; floor: number; cleared: number };
    };

export type MiniBossUnlockState =
  | { unlocked: true; miniBoss: MiniBossDef }
  | { unlocked: false; reason: "not_configured" }
  | { unlocked: false; reason: "floor_locked"; floorState: FloorUnlockState }
  | {
      unlocked: false;
      reason: "prereq_clears";
      requirement: { clears: number; recharge: boolean };
      progress: { theme: string; floor: number; cleared: number };
    };

/** 這支只讀 floor_unlocks / mini_boss_encounter_seq，normalize 過與沒過的 profile 都吃 */
type FloorProfileLike = Pick<
  Partial<MiningProfileDoc>,
  "floor_unlocks" | "mini_boss_encounter_seq"
> | null | undefined;

const themes = (dungeon?.themes || []) as ThemeDef[];
const floors = (dungeon?.floors || []) as FloorDef[];
const miniBosses = (dungeon?.miniBosses || {}) as Record<string, MiniBossConfigEntry | undefined>;

export function clearsFor(profile: FloorProfileLike, theme: string, floor: number | string): number {
  return profile?.floor_unlocks?.[theme as keyof MiningProfile["floor_unlocks"]]?.clears?.[String(floor)] || 0;
}

export function maxFloorFor(profile: FloorProfileLike, theme: string): number {
  return profile?.floor_unlocks?.[theme as keyof MiningProfile["floor_unlocks"]]?.max_floor || 0;
}

export function themeUnlockState(
  profile: FloorProfileLike,
  level: number,
  themeId: string,
): ThemeUnlockState {
  const t = themes.find((x) => x.id === themeId);
  if (!t) return { unlocked: false, reason: "unknown_theme" };
  if (!t.unlock) return { unlocked: true, theme: t };

  const need = t.unlock;
  const playerLevel = level || 0;
  if (playerLevel < (need.level || 0)) {
    return {
      unlocked: false,
      reason: "level",
      theme: t,
      requirement: need,
      progress: { level: playerLevel },
    };
  }
  if (need.prereqFloor) {
    for (const [preTheme, preFloor] of Object.entries(need.prereqFloor)) {
      const cleared = clearsFor(profile, preTheme, preFloor);
      if (cleared < (need.prereqClears || 0)) {
        return {
          unlocked: false,
          reason: "prereq_clears",
          theme: t,
          requirement: need,
          progress: { preTheme, preFloor, cleared },
        };
      }
    }
  }
  return { unlocked: true, theme: t };
}

/** listThemes 是對 config 的 themes 做 map，不可能出現 unknown_theme，所以一定帶得到 theme */
export type KnownThemeUnlockState = Exclude<ThemeUnlockState, { reason: "unknown_theme" }>;

export function listThemes(profile: FloorProfileLike, level: number): KnownThemeUnlockState[] {
  return themes.map((t) => themeUnlockState(profile, level, t.id) as KnownThemeUnlockState);
}

export function floorUnlockState(
  profile: FloorProfileLike,
  level: number,
  themeId: string,
  floorNum: number,
): FloorUnlockState {
  const themeState = themeUnlockState(profile, level, themeId);
  if (!themeState.unlocked) {
    return { unlocked: false, reason: "theme_locked", themeState };
  }
  const f = floors.find((x) => x.floor === floorNum);
  if (!f) return { unlocked: false, reason: "unknown_floor" };

  const playerLevel = level || 0;
  if (playerLevel < (f.unlockLevel || 0)) {
    return {
      unlocked: false,
      reason: "level",
      floor: f,
      requirement: { level: f.unlockLevel },
      progress: { level: playerLevel },
    };
  }
  if (f.prereqClears) {
    const need = f.prereqClears;
    const cleared = clearsFor(profile, themeId, need.floor);
    if (cleared < (need.count || 0)) {
      return {
        unlocked: false,
        reason: "prereq_clears",
        floor: f,
        requirement: need,
        progress: { theme: themeId, floor: need.floor, cleared },
      };
    }
  }
  return { unlocked: true, floor: f };
}

export function listFloors(
  profile: FloorProfileLike,
  level: number,
  themeId: string,
): FloorUnlockState[] {
  return floors.map((f) => floorUnlockState(profile, level, themeId, f.floor));
}

// 已對該主題 mini-BOSS 建立過的「通關檢查點」：上次擊敗時的 5F 累積通關數。
// 初次挑戰前為 0；每次擊敗後寫成當下的 5F 通關數（見 buildMiniBossConsumeUpdate）。
function miniBossClaimedClears(profile: FloorProfileLike, themeId: string): number {
  return (
    profile?.floor_unlocks?.[themeId as keyof MiningProfile["floor_unlocks"]]
      ?.mini_boss_claimed_clears || 0
  );
}

// 主題 mini-BOSS 可能有多種變體（config: miniBosses[theme].variants）。
// 每次遭遇「決定性」挑一隻（用 mini_boss_encounter_seq 當種子），確保面板顯示與實戰是同一隻，
// 且每次重新遭遇會輪替不同 BOSS。共用成本欄位（體力/耐久/petExp）吃 base，戰鬥數值與機制吃選中者。
export function pickMiniBoss(profile: FloorProfileLike, themeId: string): MiniBossDef | null {
  const base = miniBosses[themeId];
  if (!base) return null;
  const variants = Array.isArray(base.variants) ? base.variants : [];
  const pool: Partial<MiniBossDef>[] = [base, ...variants];
  const seq =
    profile?.mini_boss_encounter_seq?.[themeId as keyof MiningProfile["mini_boss_encounter_seq"]] || 0;
  const chosen = pool.length > 1 ? pool[seq % pool.length] : base;
  return {
    id: chosen.id || base.id,
    name: chosen.name || base.name,
    emoji: chosen.emoji || base.emoji,
    hp: chosen.hp ?? base.hp,
    atk: chosen.atk ?? base.atk,
    staminaCost: base.staminaCost,
    weaponDurabilityCost: base.weaponDurabilityCost,
    clearReward: chosen.clearReward ?? base.clearReward,
    petExp: base.petExp,
    // 機制只吃選中者本身，不從 base 繼承（避免變體莫名帶到 base 的階段二/護甲）
    phase2HpRatio: chosen.phase2HpRatio,
    phase2AtkMult: chosen.phase2AtkMult,
    armorTurns: chosen.armorTurns,
    paralyzeChance: chosen.paralyzeChance,
  };
}

export function miniBossUnlockState(
  profile: FloorProfileLike,
  level: number,
  themeId: string,
): MiniBossUnlockState {
  const f5 = floors.find((x) => x.floor === 5);
  if (!f5?.miniBossUnlock) return { unlocked: false, reason: "not_configured" };
  // mini-BOSS 必須先解鎖 5F 本身
  const f5State = floorUnlockState(profile, level, themeId, 5);
  if (!f5State.unlocked) {
    return { unlocked: false, reason: "floor_locked", floorState: f5State };
  }
  const need = f5.miniBossUnlock;
  // 「打一次就要重新蓄力」：可挑戰次數 = 上次擊敗後累積的 5F 通關數。
  // 擊敗一次後 claimed 被推到當下通關數 → available 歸零，得再刷 5F 才能再戰。
  const claimed = miniBossClaimedClears(profile, themeId);
  const cleared = clearsFor(profile, themeId, need.floor);
  const available = cleared - claimed;
  const recharging = claimed > 0; // 已擊敗過至少一次 → 進入重複挑戰的「蓄力」門檻
  const requiredClears = recharging
    ? (need.rechargeClears ?? need.clears ?? 0)
    : (need.clears || 0);

  if (available < requiredClears) {
    return {
      unlocked: false,
      reason: "prereq_clears",
      requirement: { clears: requiredClears, recharge: recharging },
      progress: { theme: themeId, floor: need.floor, cleared: available },
    };
  }
  const def = pickMiniBoss(profile, themeId);
  if (!def) return { unlocked: false, reason: "not_configured" };
  return { unlocked: true, miniBoss: def };
}

// mini-BOSS 打過一場（不論勝敗）後呼叫：把「通關檢查點」推到當下的 5F 累積通關數，
// 讓 miniBossUnlockState 的 available 歸零 → 必須重新刷 5F 才能再遇到 BOSS。
// 用「打過就消耗」而非「擊敗才消耗」，避免戰敗被卡在無限強制遭遇。
export function buildMiniBossConsumeUpdate(
  profile: FloorProfileLike,
  themeId: string,
): { set: Record<string, number> } {
  const f5 = floors.find((x) => x.floor === 5);
  const bossFloor = f5?.miniBossUnlock?.floor ?? 5;
  const cleared = clearsFor(profile, themeId, bossFloor);
  return { set: { [`floor_unlocks.${themeId}.mini_boss_claimed_clears`]: cleared } };
}

// 戰鬥成功後呼叫：把 floor_unlocks 推進。回傳要寫到 $inc / $set 的 mongo update fragments。
// - clears[theme][floor] += 1
// - 如果該樓層通關數達到下一樓的 prereqClears，把 max_floor 抬高（並 emit floor_unlocked event）
export function buildClearedUpdate(
  profile: FloorProfileLike,
  themeId: string,
  floorNum: number,
): {
  inc: Record<string, number>;
  set: Record<string, number>;
  events: { type: "floor_unlocked"; theme: string; floor: number }[];
} {
  const inc: Record<string, number> = {};
  const set: Record<string, number> = {};
  const events: { type: "floor_unlocked"; theme: string; floor: number }[] = [];

  inc[`floor_unlocks.${themeId}.clears.${floorNum}`] = 1;

  const currentMax = maxFloorFor(profile, themeId);
  const beforeCleared = clearsFor(profile, themeId, floorNum);
  const afterCleared = beforeCleared + 1;

  // 看看下一樓需要多少通關次數
  const nextFloor = floors.find((f) => f.floor === floorNum + 1);
  if (nextFloor && nextFloor.prereqClears && nextFloor.prereqClears.floor === floorNum) {
    if (
      afterCleared >= (nextFloor.prereqClears.count || 0) &&
      currentMax < nextFloor.floor
    ) {
      set[`floor_unlocks.${themeId}.max_floor`] = nextFloor.floor;
      events.push({ type: "floor_unlocked", theme: themeId, floor: nextFloor.floor });
    }
  }
  return { inc, set, events };
}
