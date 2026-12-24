import "colors";

import { DateTime } from "luxon";
import * as config from "../../config";

// Phase S5 — 限時活動 / 節日系統框架核心
//
// 設計重點：
// - 完全設定檔驅動：活動定義放 `src/config/events.json` 的 eventSystem.events，
//   開新活動只需加一筆，不必改程式。
// - 純函式為主（讀設定 + Date.now()），可被挖礦掉落 / buffResolver / 任務系統同步呼叫。
// - 活動效果在「生效視窗內」才注入：限定礦石、挖礦幸運 / 數量加成、限定任務。
// - 已結束的活動仍保留設定，使玩家背包裡的限定礦石之後仍查得到 def、賣得掉。
// - 管理員可用 force-start / force-end 進程內覆寫生效狀態（測試用，不持久化）。

const DEFAULT_TZ = "Asia/Taipei";

/** config.eventSystem.events[].effects：活動期間注入的掉落與加成 */
export interface EventEffects {
  miningLuckBonus?: number;
  miningQtyBonus?: number;
  fishingSuccessBonus?: number;
  fishingRareBonus?: number;
  extraOre?: EventOreSpec;
  extraOres?: EventOreSpec[];
  extraFish?: EventFishSpec;
  extraFishes?: EventFishSpec[];
}

/** 活動限定礦石的原始設定（normalizeOre 會補滿預設值） */
export interface EventOreSpec {
  id: string;
  name?: string;
  emoji?: string;
  rarity?: string;
  weight?: number;
  luckFactor?: number;
  price?: number;
  minQty?: number;
  maxQty?: number;
}

/** 基礎魚與活動限定魚共用的欄位（限定魚不一定帶齊 weight / rareFactor）。 */
export interface FishDefLike {
  name: string;
  emoji: string;
  rarity: string;
  price?: number;
  rareFactor?: number;
  weight?: number;
  /** 活動限定魚才有 */
  event?: boolean;
  locations?: string | string[];
}

/** 活動限定魚的原始設定；locations 省略或 "all" 表示所有釣點 */
export interface EventFishSpec {
  id: string;
  name?: string;
  emoji?: string;
  rarity?: string;
  price?: number;
  rareFactor?: number;
  weight?: number;
  locations?: string | string[];
}

/** 基礎礦石與活動限定礦石共用的欄位（限定礦不一定帶齊 weight / minQty）。 */
export interface OreDefLike {
  name: string;
  emoji: string;
  price: number;
  rarity?: string;
  weight?: number;
  luckFactor?: number;
  minQty?: number;
  maxQty?: number;
  event?: boolean;
}

export interface EventOreDef {
  name: string;
  emoji: string;
  rarity: string;
  weight: number;
  luckFactor: number;
  price: number;
  minQty: number;
  maxQty: number;
  event: true;
}

export interface EventFishDef {
  name: string;
  emoji: string;
  rarity: string;
  price: number;
  rareFactor: number;
  weight: number;
  locations: "all" | string[];
  event: true;
}

/** 活動限定任務；period 由 getEventQuests 補成 `evt-<活動 id>` */
export interface EventQuestDef {
  id: string;
  name: string;
  description: string;
  reward: number;
  target: number;
  condition?: { type: string; ore?: string; fish?: string };
  /** getEventQuests 補上的欄位之外，活動任務檔還可能帶其他鍵 */
}

/** type 決定讀哪個欄位：ore→oreKey、backpackItem→itemKey、title→titleId，其餘看 qty */
export type EventExchangeReward =
  | { type: "coins" | "cdTicket" | "batchPass"; qty: number }
  | { type: "ore"; oreKey: string; qty: number }
  | { type: "backpackItem"; itemKey: string; qty: number }
  | { type: "title"; titleId: string; qty?: number };

/** 活動兌換所的一筆；id 需全域唯一（兌換 handler 以 id 定位） */
export interface EventExchangeDef {
  id: string;
  name: string;
  emoji?: string;
  desc?: string;
  /** 限定魚從魚袋扣、限定礦石從背包扣 */
  cost: { fish: string; qty: number } | { ore: string; qty: number };
  reward: EventExchangeReward;
  limitPerUser?: number;
}

export interface EventDef {
  id: string;
  name: string;
  enabled?: boolean;
  description?: string;
  startAt?: string;
  endAt?: string;
  effects?: EventEffects;
  quests?: EventQuestDef[];
  exchange?: EventExchangeDef[];
  /** 兌換所關閉時間；省略則與 endAt 相同。讓掉落結束後仍有時間把囤貨換掉 */
  exchangeEndAt?: string;
  announcementText?: string;
  /**
   * 單一活動覆寫公告頻道 / 身分組。目前 events.json 的活動條目都沒給，
   * 實際一律走 eventSystem 頂層的設定，但讀取端保留這層覆寫。
   */
  announceChannelId?: string;
  announceRoleId?: string;
}

/** getEventQuests / getEventExchanges 回傳的「帶活動資訊」版本 */
export type EventQuest = EventQuestDef & {
  period: string;
  eventId: string;
  eventName: string;
};
export type EventExchange = EventExchangeDef & {
  eventId: string;
  eventName: string;
  exchangeEndMs: number | null;
};

// 進程內強制覆寫：id -> 'start' | 'end'。重啟即失效，僅供測試 / 臨時調整。
const forceOverrides = new Map<string, "start" | "end">();

export function cfg() {
  return config.eventSystem || {};
}

export function isSystemEnabled(): boolean {
  return cfg().enabled !== false;
}

export function timezone(): string {
  return cfg().timezone || DEFAULT_TZ;
}

export function allEvents(): EventDef[] {
  // events.json 推出來的 effects / quests / exchange 是「逐筆活動各自的字面量」聯集，
  // 彼此不相容，所以在這裡收斂成 EventDef[] 一次（計畫書 §10 的 config cast 原則）。
  return (Array.isArray(cfg().events) ? cfg().events : []) as unknown as EventDef[];
}

// 解析活動時間字串為 epoch ms。無時區資訊者以設定時區解讀；含 offset 則尊重之。
export function parseTime(str: string | null | undefined): number | null {
  if (!str) return null;
  const dt = DateTime.fromISO(str, { zone: timezone() });
  return dt.isValid ? dt.toMillis() : null;
}

export function eventWindow(event: EventDef | null | undefined): {
  startMs: number | null;
  endMs: number | null;
} {
  return { startMs: parseTime(event?.startAt), endMs: parseTime(event?.endAt) };
}

export function getForce(id: string): "start" | "end" | null {
  return forceOverrides.get(id) || null;
}

// 活動是否生效中（含 force 覆寫；停用者永不生效）
export function isActive(event: EventDef | null | undefined, nowMs = Date.now()): boolean {
  if (!event || event.enabled === false) return false;
  const ov = forceOverrides.get(event.id);
  if (ov === "start") return true;
  if (ov === "end") return false;
  const { startMs, endMs } = eventWindow(event);
  if (startMs == null || endMs == null) return false;
  return nowMs >= startMs && nowMs < endMs;
}

export function getActiveEvents(nowMs = Date.now()): EventDef[] {
  if (!isSystemEnabled()) return [];
  return allEvents().filter((e) => isActive(e, nowMs));
}

// 即將開始的活動（startMs 在 [now, now+withinMs)），依開始時間排序
export function getUpcomingEvents(
  nowMs = Date.now(),
  withinMs: number | null = null,
): EventDef[] {
  if (!isSystemEnabled()) return [];
  const within =
    withinMs != null
      ? withinMs
      : (cfg().upcomingWithinHours || 48) * 60 * 60 * 1000;
  return allEvents()
    .filter((e) => {
      if (e.enabled === false) return false;
      if (getForce(e.id) === "start") return false;
      const { startMs } = eventWindow(e);
      return startMs != null && startMs > nowMs && startMs - nowMs <= within;
    })
    .sort((a, b) => (eventWindow(a).startMs || 0) - (eventWindow(b).startMs || 0));
}

export function getEventById(id: string): EventDef | null {
  return allEvents().find((e) => e.id === id) || null;
}

// ── 礦石注入 ────────────────────────────────────────────
function normalizeOre(o: EventOreSpec): EventOreDef {
  return {
    name: o.name || o.id,
    emoji: o.emoji || "✨",
    rarity: o.rarity || "限定",
    weight: Number(o.weight) || 0,
    luckFactor: Number(o.luckFactor) || 0,
    price: Number(o.price) || 0,
    minQty: o.minQty ?? 1,
    maxQty: o.maxQty ?? (o.minQty ?? 1),
    event: true,
  };
}

// 單一活動的限定礦石清單 [{ key, def }]（支援 effects.extraOre 物件或 extraOres 陣列）
export function eventExtraOres(
  event: EventDef | null | undefined,
): Array<{ key: string; def: EventOreDef }> {
  const effects = event?.effects || {};
  const raw: EventOreSpec[] = [];
  if (effects.extraOre) raw.push(effects.extraOre);
  if (Array.isArray(effects.extraOres)) raw.push(...effects.extraOres);
  return raw
    .filter((o) => o && o.id)
    .map((o) => ({ key: o.id, def: normalizeOre(o) }));
}

// 掉落用的有效礦石表：基礎礦石 + 生效中活動的限定礦石
export function getEffectiveOreDefs(
  nowMs = Date.now(),
): Record<string, OreDefLike> {
  const base = ((config.mining && config.mining.ores) ||
    {}) as unknown as Record<string, OreDefLike>;
  const merged: Record<string, OreDefLike> = { ...base };
  for (const e of getActiveEvents(nowMs)) {
    for (const { key, def } of eventExtraOres(e)) merged[key] = def;
  }
  return merged;
}

// 解析任一礦石 def（顯示 / 計價用）：基礎 → 生效活動 → 任一活動（含已結束，
// 讓玩家背包裡的限定礦石之後仍查得到名稱與賣價）。
export function resolveOreDef(key: string, nowMs = Date.now()) {
  const base = ((config.mining && config.mining.ores) ||
    {}) as unknown as Record<string, OreDefLike | undefined>;
  if (base[key]) return base[key];
  for (const e of getActiveEvents(nowMs)) {
    for (const { key: k, def } of eventExtraOres(e)) if (k === key) return def;
  }
  for (const e of allEvents()) {
    for (const { key: k, def } of eventExtraOres(e)) if (k === key) return def;
  }
  return null;
}

// 背包 / 賣出清單用的礦石表：基礎礦石 + 所有活動的限定礦石（含已結束，讓囤貨仍看得到、賣得掉）。
export function getAllOreDefs(): Record<string, OreDefLike> {
  const merged: Record<string, OreDefLike> = {
    ...((config.mining?.ores || {}) as unknown as Record<string, OreDefLike>),
  };
  for (const e of allEvents()) {
    for (const { key, def } of eventExtraOres(e)) if (!merged[key]) merged[key] = def;
  }
  return merged;
}

// ── 魚類注入（釣魚限時活動）────────────────────────────
// 與礦石同構，差別在釣魚掉落表是「分釣點」的：限定魚可指定出沒的釣點與掉落權重，
// 只在生效活動且該釣點才混進魚群。魚定義（名稱/賣價/rareFactor）則跨釣點共用。
function normalizeFish(f: EventFishSpec): EventFishDef {
  const locations =
    f.locations == null || f.locations === "all"
      ? "all"
      : Array.isArray(f.locations)
        ? f.locations
        : [f.locations];
  return {
    name: f.name || f.id,
    emoji: f.emoji || "🐟",
    rarity: f.rarity || "限定",
    price: Number(f.price) || 0,
    rareFactor: Number(f.rareFactor) || 0,
    weight: Number(f.weight) || 0,
    locations,
    event: true,
  };
}

// 單一活動的限定魚清單 [{ key, def }]（支援 effects.extraFish 物件或 extraFishes 陣列）
export function eventExtraFish(
  event: EventDef | null | undefined,
): Array<{ key: string; def: EventFishDef }> {
  const effects = event?.effects || {};
  const raw: EventFishSpec[] = [];
  if (effects.extraFish) raw.push(effects.extraFish);
  if (Array.isArray(effects.extraFishes)) raw.push(...effects.extraFishes);
  return raw
    .filter((f) => f && f.id)
    .map((f) => ({ key: f.id, def: normalizeFish(f) }));
}

function fishAppearsAt(def: EventFishDef, location: string): boolean {
  return (
    def.locations === "all" ||
    (Array.isArray(def.locations) && def.locations.includes(location))
  );
}

// 掉落用的有效魚權重表：某釣點的基礎魚權重 + 生效中活動、且在該釣點出沒的限定魚權重。
export function getEffectiveFishWeights(
  location: string,
  nowMs = Date.now(),
): Record<string, number> {
  const base: Record<string, number> = {
    ...((config.fishing?.dropTable as Record<string, Record<string, number> | undefined>)?.[
      location
    ] || {}),
  };
  for (const e of getActiveEvents(nowMs)) {
    for (const { key, def } of eventExtraFish(e)) {
      if (fishAppearsAt(def, location)) base[key] = def.weight;
    }
  }
  return base;
}

// 有效魚定義表（顯示 / 計價用）：基礎魚 + 生效中活動限定魚。
export function getEffectiveFishDefs(nowMs = Date.now()): Record<string, FishDefLike> {
  const base = {
    ...((config.fishing?.fish || {}) as unknown as Record<string, FishDefLike>),
  };
  for (const e of getActiveEvents(nowMs)) {
    for (const { key, def } of eventExtraFish(e)) base[key] = def;
  }
  return base;
}

// 解析任一魚 def（顯示 / 計價）：基礎 → 生效活動 → 任一活動（含已結束，
// 讓玩家魚袋裡的限定魚之後仍查得到名稱與賣價）。比照 resolveOreDef。
export function resolveFishDef(key: string, nowMs = Date.now()): FishDefLike | null {
  const base = (config.fishing?.fish || {}) as unknown as Record<string, FishDefLike | undefined>;
  if (base[key]) return base[key];
  for (const e of getActiveEvents(nowMs)) {
    for (const { key: k, def } of eventExtraFish(e)) if (k === key) return def;
  }
  for (const e of allEvents()) {
    for (const { key: k, def } of eventExtraFish(e)) if (k === key) return def;
  }
  return null;
}

export function getFishingSuccessBonus(nowMs = Date.now()): number {
  return getActiveEvents(nowMs).reduce(
    (s, e) => s + (Number(e.effects?.fishingSuccessBonus) || 0),
    0,
  );
}

export function getFishingRareBonus(nowMs = Date.now()): number {
  return getActiveEvents(nowMs).reduce(
    (s, e) => s + (Number(e.effects?.fishingRareBonus) || 0),
    0,
  );
}

// ── buff 注入 ──────────────────────────────────────────
export function getMiningLuckBonus(nowMs = Date.now()): number {
  return getActiveEvents(nowMs).reduce(
    (s, e) => s + (Number(e.effects?.miningLuckBonus) || 0),
    0,
  );
}

export function getMiningQtyBonus(nowMs = Date.now()): number {
  return getActiveEvents(nowMs).reduce(
    (s, e) => s + (Number(e.effects?.miningQtyBonus) || 0),
    0,
  );
}

// ── 任務注入 ──────────────────────────────────────────
// 生效中活動的限定任務，period 標成 `evt-<id>`，questService 以此 token 作週期鍵。
export function getEventQuests(nowMs = Date.now()): EventQuest[] {
  const out: EventQuest[] = [];
  for (const e of getActiveEvents(nowMs)) {
    for (const q of e.quests || []) {
      out.push({
        ...q,
        period: `evt-${e.id}`,
        eventId: e.id,
        eventName: e.name,
      });
    }
  }
  return out;
}

export function getEventQuestById(id: string, nowMs = Date.now()): EventQuest | null {
  return getEventQuests(nowMs).find((q) => q.id === id) || null;
}

// ── 限定兌換所 ─────────────────────────────────────────
export function exchangeEndMs(event: EventDef): number | null {
  return parseTime(event.exchangeEndAt) ?? eventWindow(event).endMs;
}

function isExchangeOpen(event: EventDef, nowMs: number): boolean {
  if (isActive(event, nowMs)) return true;
  if (event.enabled === false || getForce(event.id) === "end") return false;
  const { startMs } = eventWindow(event);
  const endMs = exchangeEndMs(event);
  return startMs != null && endMs != null && nowMs >= startMs && nowMs < endMs;
}

// 開放兌換中的項目（成本＝限定魚或限定礦石、獎勵＝金幣/CD券/通行證/稱號…）。
// 每筆帶上所屬活動資訊，id 需全域唯一（兌換 handler 以 id 定位）。
export function getEventExchanges(nowMs = Date.now()): EventExchange[] {
  const out: EventExchange[] = [];
  if (!isSystemEnabled()) return out;
  for (const e of allEvents().filter((ev) => isExchangeOpen(ev, nowMs))) {
    for (const x of e.exchange || []) {
      if (x && x.id) {
        out.push({ ...x, eventId: e.id, eventName: e.name, exchangeEndMs: exchangeEndMs(e) });
      }
    }
  }
  return out;
}

export function getEventExchangeById(id: string, nowMs = Date.now()): EventExchange | null {
  return getEventExchanges(nowMs).find((x) => x.id === id) || null;
}

/**
 * 併進 applyQuestHooks 的鉤點。欄位與 features/quests/types 的 QuestHook 一致，
 * 但這裡不 import 過來（eventEngine 不該相依 quests），呼叫端會補 delta。
 */
export interface EventQuestHook {
  questId: string;
  type?: string;
  delta?: number;
  key?: string;
}

// 取得某觸發類型（如 'mine_count'）對應的進度 hook，供指令層併入 applyQuestHooks。
// ctx 可帶 { ore }，活動任務可用 condition.ore 過濾特定礦石。
export function getEventQuestHooksByType(
  type: string,
  ctx: { ore?: string; fish?: string } = {},
  nowMs = Date.now(),
): EventQuestHook[] {
  const hooks: EventQuestHook[] = [];
  for (const q of getEventQuests(nowMs)) {
    const cond = q.condition;
    if (!cond || cond.type !== type) continue;
    if (cond.ore && ctx.ore && cond.ore !== ctx.ore) continue;
    if (cond.fish && ctx.fish && cond.fish !== ctx.fish) continue;
    hooks.push({ questId: q.id });
  }
  return hooks;
}

// ── 管理員 force 覆寫 ──────────────────────────────────
export function forceStart(id: string): boolean {
  if (!getEventById(id)) return false;
  forceOverrides.set(id, "start");
  return true;
}

export function forceEnd(id: string): boolean {
  if (!getEventById(id)) return false;
  forceOverrides.set(id, "end");
  return true;
}

export function clearForce(id: string): boolean {
  return forceOverrides.delete(id);
}

// 活動狀態標籤（給管理 / 公告用）
export function statusOf(event: EventDef, nowMs = Date.now()): string {
  if (event.enabled === false) return "disabled";
  const ov = getForce(event.id);
  if (ov === "start") return "active";
  if (ov === "end") return "ended";
  const { startMs, endMs } = eventWindow(event);
  if (startMs == null || endMs == null) return "invalid";
  if (nowMs < startMs) return "upcoming";
  if (nowMs >= endMs) return "ended";
  return "active";
}
