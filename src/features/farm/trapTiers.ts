import "colors";
import { craft } from "../../config";

// 陷阱分兩階：鐵礦打造的簡易陷阱好取得但有機率失效，碎片打造的高級陷阱必定抵擋。
// 兩階共用同一個「總抵擋次數」上限，抵擋時由弱到強消耗（把可靠的留到後面）。
// 名稱 / 欄位 / 機率一律從這裡查，不要在各 view 各自複製一份。

/** 一階陷阱的設定；field 是存在 miningProfile 上的「剩餘抵擋次數」欄位名 */
export interface TrapTier {
  id: string;
  name: string;
  emoji?: string;
  field: string;
  blocksPerCraft?: number;
  /** 抵擋成功率，1 = 必定抵擋 */
  blockChance?: number;
  /** 擋下時拿到打贏逼幣的幾成 */
  rewardPct?: number;
}

/** 陷阱次數的欄位名由 config 決定（動態字串），所以讀取端只要是物件就行 */
type TrapHolder = object | null | undefined;

const usesOfField = (profile: TrapHolder, field: string): number =>
  Number((profile as Record<string, unknown> | null | undefined)?.[field]) || 0;

const cfg = () => craft?.advancedTrap || {};

const FALLBACK: Record<string, Omit<TrapTier, "id">> = {
  advanced: { name: "高級陷阱", emoji: "⚙️", field: "advanced_trap_uses", blocksPerCraft: 4, blockChance: 1 },
};

// 弱 → 強，消耗順序與顯示順序都照這個
export function tiers(): TrapTier[] {
  const t = (cfg().tiers || FALLBACK) as Record<string, Omit<TrapTier, "id">>;
  return Object.entries(t)
    .map(([id, def]) => ({ id, ...def }))
    .sort((a, b) => (a.blockChance ?? 1) - (b.blockChance ?? 1));
}

// id 認不得（含 undefined）時回最強的一階，與轉換前的 find() 行為一致
export function trapTier(id: string | undefined): TrapTier {
  const list = tiers();
  return list.find((t) => t.id === id) || list[list.length - 1];
}

export const dailyPaidBlocks = () => cfg().dailyPaidBlocks ?? 8;

export const maxStack = () => cfg().maxStack ?? 12;

export function usesOf(profile: TrapHolder, tierId: string): number {
  return usesOfField(profile, trapTier(tierId).field);
}

export function totalTrapUses(profile: TrapHolder): number {
  return tiers().reduce((s, t) => s + usesOfField(profile, t.field), 0);
}

/** 自動使用的開關，預設開 */
export const isAutoOn = (profile: TrapHolder) =>
  (profile as { farm_trap_off?: boolean } | null | undefined)?.farm_trap_off !== true;

export const rewardText = () =>
  `擋下怪物時，${tiers().map((t) => `${t.name}拿打贏逼幣的 ${Math.round((t.rewardPct ?? 0) * 100)}%`).join("、")}，每天最多 ${dailyPaidBlocks()} 次`;

export interface TrapReport {
  trapBlocksBlocked: number;
  trapFailures: number;
  trapCoins: number;
  trapUnpaid: number;
}

/** 這次陷阱做了什麼。農場面板與收成的成功、失敗訊息共用，免得錢進了錢包卻沒人說。 */
export function reportLines(r: TrapReport | null | undefined): string[] {
  if (!r) return [];
  const lines: string[] = [];
  if (r.trapBlocksBlocked > 0) {
    lines.push(`🪤 **陷阱抵擋了 ${r.trapBlocksBlocked} 次來犯**${r.trapCoins > 0 ? `，拿到 **+${r.trapCoins.toLocaleString()}** 幣` : ""}`);
    lines.push("-# 自己打贏可以拿全部，要自己打就到 /背包 的農場頁關閉陷阱");
  }
  if (r.trapUnpaid > 0) lines.push(`-# 陷阱逼幣每天最多領 ${dailyPaidBlocks()} 次，有 ${r.trapUnpaid} 次沒拿到`);
  // 簡易陷阱會失效，不講的話玩家會以為「明明有陷阱還被偷襲」是 bug
  if (r.trapFailures > 0) lines.push(`💥 **有 ${r.trapFailures} 個簡易陷阱沒夾住**，該地塊仍被入侵`);
  return lines;
}

// 玩家可見的持有摘要，例：「🪤 簡易陷阱 ×4（70% 抵擋）・⚙️ 高級陷阱 ×8」
export function describeHoldings(profile: TrapHolder): string[] {
  return tiers()
    .filter((t) => usesOfField(profile, t.field) > 0)
    .map((t) => {
      const pct = Math.round((t.blockChance ?? 1) * 100);
      const rate = pct >= 100 ? "" : `（${pct}% 抵擋）`;
      return `${t.emoji || "🪤"} ${t.name} ×${usesOfField(profile, t.field)}${rate}`;
    });
}
