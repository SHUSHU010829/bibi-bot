// 魔王技能的 config 查表：只讀 boss.skills，不碰 DB、不碰 Discord、不 require 任何
// 其他 boss 模組。
//
// 為什麼單獨一支：bossBars 需要 skillDef（查破條爆發的定義），bossSkills 需要 bossBars
// 的反攻號角與回血上限 —— 兩邊互相 require 形成循環（計畫書 §2.6 的第 1 條）。
// 原本 bossSkills 是用函式內的延遲 require 繞過去。把這幾支純查表的函式抽到這裡之後，
// 依賴方向就只剩 bossBars → bossSkillDefs ← bossSkills → bossBars，循環消失。

import { boss } from "../../config";

/** 一個技能的定義（config: boss.skills.list[]） */
export interface BossSkillDef {
  key: string;
  name: string;
  emoji?: string;
  weight?: number;
  durationSec?: number;
  /** 全場受到的傷害倍率（岩甲 0.45、燃燒 1.2…） */
  damageTakenMult?: number;
  /** 反擊率加成 */
  counterBonus?: number;
  /** 禁會心 */
  disableCrit?: boolean;
  /** 回血百分比（深淵吸食） */
  healPct?: number;
  /** 全場再累積幾次出手就提前解除 */
  breakHits?: number;
  /** 只有討伐道具能掛，魔王自己不會施放 */
  itemOnly?: boolean;
  castMessage?: string;
  castHint?: string;
  breakMessage?: string;
  expireMessage?: string;
  statusLabel?: string;
}

interface BossSkillsCfg {
  enabled?: boolean;
  firstCastAfterMin?: number;
  intervalMinutes?: number;
  intervalJitterMinutes?: number;
  list?: BossSkillDef[];
}

export function scfg(): BossSkillsCfg {
  return (boss?.skills || {}) as BossSkillsCfg;
}

function skillList(): BossSkillDef[] {
  const list = scfg().list;
  return Array.isArray(list) ? list : [];
}

export function skillDef(key: string | null | undefined): BossSkillDef | null {
  return skillList().find((s) => s.key === key) || null;
}

// itemOnly 的 debuff（燃燒 / 感電）只有討伐道具能掛上去，魔王自己不會施放。
export function castableSkills(): BossSkillDef[] {
  return skillList().filter((s) => !s.itemOnly);
}
