import type { MemberLike } from "../../utils/memberRoles";
import type { BossPhase } from "../../types/db";
import logger = require("../../utils/logger");

// 極輕量跨系統事件匯流排。新玩法（圖鑑 / 寵物 / 賽季通行證…）以訂閱方式接事件，
// 不在各 service 裡互相寫死 hook。
//
// 設計合約：
// - 同步呼叫；emit 不 await。listener 拋錯由 bus 吞掉，不影響呼叫端主流程。
// - listener 回傳 Promise 也接受，但 bus 不等；listener 自負錯誤處理。
// - emit 只在「DB 寫入完成、結果已確定」之後呼叫，subscriber 讀到的狀態才一致。
//
// 事件與 payload 的契約寫在下面的 BusEvents，新增事件時加一條（計畫書 §11 #7）。

/** 每位玩家的事件都帶這兩個 id */
interface ActorRef {
  userId: string;
  guildId: string;
}

export interface BusEvents {
  "coin.delta": ActorRef & {
    delta: number;
    source: string;
    meta?: Record<string, unknown>;
    member?: MemberLike | null;
    username?: string;
  };
  "item.gained": ActorRef & {
    itemType: string;
    itemId: string;
    qty: number;
    source: string;
  };
  "item.consumed": ActorRef & {
    itemType: string;
    itemId: string;
    qty: number;
    sink: string;
  };
  "mine.done": ActorRef & { ore: string; qty: number; mineCountTotal: number };
  "fish.done": ActorRef & {
    caught: boolean;
    fish?: string;
    location: string;
    fishCountTotal: number;
  };
  "harvest.done": ActorRef & { crop: string | null; coins: number; plotIndex: number };
  "boss.attacked": ActorRef & {
    bossId: string;
    damage: number;
    isCounter: boolean;
    phaseAfter: BossPhase;
  };
  "boss.killed": ActorRef & { bossId: string };
  /** theme / floor 只有深層樓層版的地下城會帶 */
  "dungeon.cleared": ActorRef & {
    won: boolean;
    monster: string;
    dungeonCount: number;
    theme?: string;
    floor?: number;
  };
  "dungeon.floor_unlocked": ActorRef & { theme: string; floor: number };
  "dungeon.mini_boss_defeated": ActorRef & { theme: string; killCount: number };
}

export type BusEventName = keyof BusEvents;

type Listener<K extends BusEventName> = (payload: BusEvents[K]) => unknown;

const handlers = new Map<BusEventName, Set<Listener<BusEventName>>>();

export function on<K extends BusEventName>(event: K, fn: Listener<K>): () => void {
  if (typeof fn !== "function") return () => {};
  if (!handlers.has(event)) handlers.set(event, new Set());
  handlers.get(event)!.add(fn as Listener<BusEventName>);
  return () => off(event, fn);
}

export function off<K extends BusEventName>(event: K, fn: Listener<K>): void {
  handlers.get(event)?.delete(fn as Listener<BusEventName>);
}

export function emit<K extends BusEventName>(event: K, payload: BusEvents[K]): void {
  const set = handlers.get(event);
  if (!set || set.size === 0) return;
  for (const fn of set) {
    try {
      const r = fn(payload) as { catch?: (cb: (e: unknown) => void) => void };
      if (r && typeof r.catch === "function") {
        r.catch((e) =>
          logger.error(`[eventBus] async listener ${event} rejected: ${e}`)
        );
      }
    } catch (e) {
      logger.error(`[eventBus] listener ${event} threw: ${e}`);
    }
  }
}

export function listenerCount(event: BusEventName): number {
  return handlers.get(event)?.size || 0;
}
