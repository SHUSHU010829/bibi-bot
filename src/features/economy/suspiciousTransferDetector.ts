import type { Client } from "discord.js";
import type { Filter } from "mongodb";

import { coinSystem } from "../../config";
import { raiseSuspicion } from "./suspiciousAlert";
import type { CoinTransaction } from "../../types/db";
import logger = require("../../utils/logger");

// 偵測過去 N 小時內 A↔B 雙向轉帳，回傳超過閾值的配對。
// 用於：
// 1) transfer.js 即時告警（singlePair 模式：給定 A、B，只算這一組）
// 2) 每日播報（scanAll 模式：掃所有近期 transfer_out，列出全部可疑配對）
//
// 重要：MongoDB Aggregation 沒有 abs sum 直接套用，這裡用 |amount| 還原為「轉了多少」。
// transfer_out 的 amount 為負（含手續費），meta.amount 才是實際轉出金額；統一以 meta.amount 為準。

const TRANSFER_OUT = "transfer_out";
const EVENT_PRIZE = "event_prize";
const COMMISSION_PAYOUT = "commission_payout";

/** A↔B 雙向對敲的偵測結果（雙向各自都達閾值才成立） */
export interface PairDetection {
  userA: string;
  userB: string;
  aToB: number;
  bToA: number;
  total: number;
  threshold: number;
  hours: number;
  firstAtoBAt: Date | null;
  lastAtoBAt: Date | null;
  firstBtoAAt: Date | null;
  lastBtoAAt: Date | null;
  docCount: number;
}

/** 全服掃描時的配對累積（不帶 first/last 的單向細分，改記整體區間） */
export interface ScannedPair {
  guildId: string;
  userA: string;
  userB: string;
  aToB: number;
  bToA: number;
  firstAt: Date;
  lastAt: Date;
  docCount: number;
  total: number;
  threshold: number;
  hours: number;
}

/** from → (to → 期間內累積轉出金額) */
export type DirectedEdges = Map<string, Map<string, number>>;

/** 一條回到起點的資金環；minEdge 是環內最小單邊金額 */
export interface RingDetection {
  cycle: string[];
  minEdge: number;
}

// 只採計「錢真的到對方手上」的紀錄：
// - meta.held：託管中，收款人還沒按收下，金流尚未成立
// - meta.refunded：已退回（拒收 / 逾時 / 取消），金流從未成立
// 少了這層過濾，收款人一拒收就會被判定為對敲而扣信用分。
const SETTLED_ONLY = {
  "meta.held": { $ne: true },
  "meta.refunded": { $ne: true },
};

const getThreshold = (): number =>
  coinSystem?.transfer?.suspiciousThreshold ?? 5000;

const getLookbackHours = (): number =>
  coinSystem?.dailyEconomyReport?.suspiciousLookbackHours ?? 24;

// 回傳 Date 物件對應 N 小時前
const lookbackDate = (hours: number): Date =>
  new Date(Date.now() - hours * 60 * 60 * 1000);

// 取單筆 transfer_out 的「實際轉出金額」（不含手續費）
export const transferAmountOf = (doc: Partial<CoinTransaction> | null | undefined): number => {
  const metaAmt = Number(doc?.meta?.amount);
  if (Number.isFinite(metaAmt) && metaAmt > 0) return metaAmt;
  // 後備：用 |amount| - fee
  const fee = Number(doc?.meta?.fee || 0);
  return Math.max(0, Math.abs(Number(doc?.amount || 0)) - fee);
};

// 偵測 A 與 B 之間在 lookback 內的雙向轉帳；若雙向總額 > 閾值，回傳細節。
export async function detectPair(
  client: Client,
  {
    guildId,
    userA,
    userB,
    hours,
    threshold,
  }: { guildId?: string; userA: string; userB: string; hours?: number; threshold?: number },
): Promise<PairDetection | null> {
  if (!client?.coinTransactionsCollection) return null;
  const lookback = hours ?? getLookbackHours();
  const min = threshold ?? getThreshold();
  const since = lookbackDate(lookback);

  const docs = await client.coinTransactionsCollection
    .find({
      guildId,
      createdAt: { $gte: since },
      ...SETTLED_ONLY,
      $or: [
        { source: TRANSFER_OUT, userId: userA, "meta.counterparty": userB },
        { source: TRANSFER_OUT, userId: userB, "meta.counterparty": userA },
        { source: COMMISSION_PAYOUT, userId: userB, "meta.requesterId": userA },
        { source: COMMISSION_PAYOUT, userId: userA, "meta.requesterId": userB },
      ],
    })
    .sort({ createdAt: 1 })
    .toArray();

  if (docs.length === 0) return null;

  let aToB = 0;
  let bToA = 0;
  let firstAtoBAt: Date | null = null;
  let lastBtoAAt: Date | null = null;
  let firstBtoAAt: Date | null = null;
  let lastAtoBAt: Date | null = null;
  for (const d of docs) {
    const amt = transferAmountOf(d);
    if (edgeEndpointsOf(d).from === userA) {
      aToB += amt;
      if (!firstAtoBAt) firstAtoBAt = d.createdAt;
      lastAtoBAt = d.createdAt;
    } else {
      bToA += amt;
      if (!firstBtoAAt) firstBtoAAt = d.createdAt;
      lastBtoAAt = d.createdAt;
    }
  }

  // 對敲＝雙向各自都達到閾值才算（單向大額、另一向零星不算洗幣）
  if (aToB < min || bToA < min) return null;
  const total = aToB + bToA;

  return {
    userA,
    userB,
    aToB,
    bToA,
    total,
    threshold: min,
    hours: lookback,
    firstAtoBAt,
    lastAtoBAt,
    firstBtoAAt,
    lastBtoAAt,
    docCount: docs.length,
  };
}

// 掃描全部 lookback 內 transfer_out，列出所有雙向總額 > 閾值的配對
export async function scanAllPairs(
  client: Client,
  { guildId, hours, threshold }: { guildId?: string; hours?: number; threshold?: number } = {},
): Promise<ScannedPair[]> {
  if (!client?.coinTransactionsCollection) return [];
  const lookback = hours ?? getLookbackHours();
  const min = threshold ?? getThreshold();
  const since = lookbackDate(lookback);

  const filter: Filter<CoinTransaction> = {
    source: { $in: [TRANSFER_OUT, COMMISSION_PAYOUT] },
    createdAt: { $gte: since },
    ...SETTLED_ONLY,
  };
  if (guildId) filter.guildId = guildId;

  const docs = await client.coinTransactionsCollection
    .find(filter)
    .sort({ createdAt: 1 })
    .toArray();

  // 以 sorted pair 為 key 累積
  const pairs = new Map<string, Omit<ScannedPair, "total" | "threshold" | "hours">>();
  for (const d of docs) {
    const { from, to } = edgeEndpointsOf(d);
    if (!from || !to) continue;
    const [a, b] = [from, to].sort();
    const key = `${d.guildId || ""}|${a}|${b}`;
    if (!pairs.has(key)) {
      pairs.set(key, {
        guildId: d.guildId,
        userA: a,
        userB: b,
        aToB: 0,
        bToA: 0,
        firstAt: d.createdAt,
        lastAt: d.createdAt,
        docCount: 0,
      });
    }
    const p = pairs.get(key)!;
    const amt = transferAmountOf(d);
    if (from === a) p.aToB += amt;
    else p.bToA += amt;
    if (d.createdAt < p.firstAt) p.firstAt = d.createdAt;
    if (d.createdAt > p.lastAt) p.lastAt = d.createdAt;
    p.docCount += 1;
  }

  const out: ScannedPair[] = [];
  for (const p of pairs.values()) {
    // 對敲＝雙向各自都達到閾值才算
    if (p.aToB < min || p.bToA < min) continue;
    const total = p.aToB + p.bToA;
    out.push({ ...p, total, threshold: min, hours: lookback });
  }
  // 由總額大到小
  out.sort((x, y) => y.total - x.total);
  return out;
}

// ── 圈狀轉帳偵測（A→B→C→A，資金繞一圈回到起點）─────────────────────────────
const getRingMinEdge = (): number => coinSystem?.transfer?.ringMinEdge ?? getThreshold();
const getRingMaxLen = (): number => coinSystem?.transfer?.ringMaxLen ?? 4;

// meta 是 Record<string, unknown>，對手方 / 主辦人 id 在型別上是 unknown，這裡收斂成一處轉換。
function metaString(doc: Partial<CoinTransaction> | null | undefined, key: string): string | null {
  const v = doc?.meta?.[key];
  return typeof v === "string" ? v : null;
}

const counterpartyOf = (doc: Partial<CoinTransaction> | null | undefined): string | null =>
  metaString(doc, "counterparty");

// 從一筆金流紀錄還原有向邊的 from/to：
// - transfer_out：userId → meta.counterparty
// - event_prize：meta.hostId（出資主辦人）→ userId（得獎者）
function edgeEndpointsOf(d: CoinTransaction): { from: string | null; to: string | null } {
  if (d.source === EVENT_PRIZE) return { from: metaString(d, "hostId"), to: d.userId };
  if (d.source === COMMISSION_PAYOUT) return { from: metaString(d, "requesterId"), to: d.userId };
  return { from: d.userId, to: counterpartyOf(d) };
}

// 建有向邊：from → Map(to → 期間內累積轉出金額)。自轉、0 額不計。
// 含玩家轉帳與活動獎金發放，讓活動獎金無法當作偵測盲區的側通道。
export async function buildDirectedEdges(
  client: Client,
  { guildId, hours }: { guildId?: string; hours?: number } = {},
): Promise<DirectedEdges> {
  if (!client?.coinTransactionsCollection) return new Map();
  const since = lookbackDate(hours ?? getLookbackHours());
  const filter: Filter<CoinTransaction> = {
    source: { $in: [TRANSFER_OUT, EVENT_PRIZE, COMMISSION_PAYOUT] },
    createdAt: { $gte: since },
    ...SETTLED_ONLY,
  };
  if (guildId) filter.guildId = guildId;
  const docs = await client.coinTransactionsCollection.find(filter).toArray();
  const edges: DirectedEdges = new Map();
  for (const d of docs) {
    const { from, to } = edgeEndpointsOf(d);
    if (!from || !to || from === to) continue;
    const amt = transferAmountOf(d);
    if (amt <= 0) continue;
    if (!edges.has(from)) edges.set(from, new Map());
    const m = edges.get(from)!;
    m.set(to, (m.get(to) || 0) + amt);
  }
  return edges;
}

// 從有向邊圖取 a、b 之間的雙向累積金額。
export function pairTotalFromEdges(
  edges: DirectedEdges,
  a: string,
  b: string,
): { aToB: number; bToA: number; total: number } {
  const aToB = edges.get(a)?.get(b) || 0;
  const bToA = edges.get(b)?.get(a) || 0;
  return { aToB, bToA, total: aToB + bToA };
}

// 從 start 找一條長度 3~maxLen、每段 ≥ minEdge、且回到 start 的環（DFS，找到即回傳）。
export function detectRingFrom(
  edges: DirectedEdges,
  start: string,
  { maxLen = 4, minEdge = 0 }: { maxLen?: number; minEdge?: number } = {},
): RingDetection | null {
  const path = [start];
  const visited = new Set([start]);
  let found: RingDetection | null = null;
  function dfs(node: string, minAmt: number): void {
    if (found || path.length > maxLen) return;
    const outs = edges.get(node);
    if (!outs) return;
    for (const [to, amt] of outs) {
      if (amt < minEdge) continue;
      if (to === start) {
        if (path.length >= 3) found = { cycle: [...path], minEdge: Math.min(minAmt, amt) };
        continue;
      }
      if (visited.has(to)) continue;
      visited.add(to);
      path.push(to);
      dfs(to, Math.min(minAmt, amt));
      path.pop();
      visited.delete(to);
      if (found) return;
    }
  }
  dfs(start, Infinity);
  return found;
}

// 掃全服環（每日報表用），依成員集合去重、環內最小單邊由大到小排序。
export async function scanRings(
  client: Client,
  {
    guildId,
    hours,
    minEdge,
    maxLen,
  }: { guildId?: string; hours?: number; minEdge?: number; maxLen?: number } = {},
): Promise<RingDetection[]> {
  const edges = await buildDirectedEdges(client, { guildId, hours });
  const min = minEdge ?? getRingMinEdge();
  const len = maxLen ?? getRingMaxLen();
  const seen = new Set<string>();
  const rings: RingDetection[] = [];
  for (const start of edges.keys()) {
    const r = detectRingFrom(edges, start, { maxLen: len, minEdge: min });
    if (!r) continue;
    const key = [...r.cycle].sort().join("|");
    if (seen.has(key)) continue;
    seen.add(key);
    rings.push(r);
  }
  rings.sort((a, b) => b.minEdge - a.minEdge);
  return rings;
}

// transfer.js 完成轉帳後呼叫；非阻塞、錯誤吞掉只寫 console。同時查雙向對敲與圈狀轉帳。
export function fireImmediateCheck(
  client: Client,
  { guildId, senderId, recipientId }: { guildId: string; senderId: string; recipientId: string },
): void {
  Promise.resolve()
    .then(async () => {
      const cfg = coinSystem?.transfer;
      if (!cfg) return;

      const pair = await detectPair(client, { guildId, userA: senderId, userB: recipientId });
      const edges = await buildDirectedEdges(client, { guildId });
      const ring = detectRingFrom(edges, senderId, {
        maxLen: getRingMaxLen(),
        minEdge: getRingMinEdge(),
      });
      if (!pair && !ring) return;

      // pair 成立時雙向各自都有紀錄，所以 last*At 不會是 null；留 0 只是把原本
      // `new Date(null)`（= epoch 0）的語意寫明白。
      const minutesAgo = (date: Date | null) =>
        Math.max(0, Math.round((Date.now() - (date ? date.getTime() : 0)) / 60000));

      if (pair) {
        await raiseSuspicion(client, {
          guildId,
          kind: "pair",
          users: [senderId, recipientId],
          description:
            `<@${senderId}> → <@${recipientId}>：${pair.aToB.toLocaleString()} credits（最近 ${minutesAgo(pair.lastAtoBAt)} 分鐘前）\n` +
            `<@${recipientId}> → <@${senderId}>：${pair.bToA.toLocaleString()} credits（最近 ${minutesAgo(pair.lastBtoAAt)} 分鐘前）`,
          fields: [
            {
              name: `${pair.hours}h 雙向總額`,
              value: `**${pair.total.toLocaleString()}** credits（閾值 ${pair.threshold.toLocaleString()}）`,
            },
          ],
        });
      }

      if (ring) {
        const chain = `${ring.cycle.map((u) => `<@${u}>`).join(" → ")} → <@${ring.cycle[0]}>`;
        await raiseSuspicion(client, {
          guildId,
          kind: "ring",
          users: ring.cycle,
          description: `資金繞一圈回到起點：\n${chain}`,
          fields: [
            {
              name: "環內最小單邊",
              value: `**${ring.minEdge.toLocaleString()}** credits（${ring.cycle.length} 人參與）`,
            },
          ],
        });
      }
    })
    .catch((e) => {
      logger.error(`[SUSP-XFER] 偵測失敗: ${e?.message || e}`);
    });
}

// 活動結算後呼叫：把主辦人與各得獎者的金流（含活動獎金）走一次 pair/ring 偵測。
// 非阻塞、錯誤吞掉只寫 console，與 fireImmediateCheck 同一套告警邏輯。
export function fireEventPayoutCheck(
  client: Client,
  { guildId, hostId, winnerIds }: { guildId: string; hostId: string; winnerIds: string[] },
): void {
  Promise.resolve()
    .then(async () => {
      if (!coinSystem?.transfer) return;
      const edges = await buildDirectedEdges(client, { guildId });
      const threshold = getThreshold();

      const flagged = new Set<string>();
      for (const winnerId of winnerIds || []) {
        if (!winnerId || winnerId === hostId || flagged.has(winnerId)) continue;
        const { aToB, bToA, total } = pairTotalFromEdges(edges, hostId, winnerId);
        if (aToB >= threshold && bToA >= threshold) {
          flagged.add(winnerId);
          await raiseSuspicion(client, {
            guildId,
            kind: "pair",
            users: [hostId, winnerId],
            description:
              `<@${hostId}> → <@${winnerId}>：${aToB.toLocaleString()} credits（含活動獎金）\n` +
              `<@${winnerId}> → <@${hostId}>：${bToA.toLocaleString()} credits`,
            fields: [
              {
                name: `${getLookbackHours()}h 雙向總額`,
                value: `**${total.toLocaleString()}** credits（閾值 ${threshold.toLocaleString()}）`,
              },
            ],
          });
        }
      }

      const ring = detectRingFrom(edges, hostId, {
        maxLen: getRingMaxLen(),
        minEdge: getRingMinEdge(),
      });
      if (ring) {
        const chain = `${ring.cycle.map((u) => `<@${u}>`).join(" → ")} → <@${ring.cycle[0]}>`;
        await raiseSuspicion(client, {
          guildId,
          kind: "ring",
          users: ring.cycle,
          description: `資金繞一圈回到起點（含活動獎金）：\n${chain}`,
          fields: [
            {
              name: "環內最小單邊",
              value: `**${ring.minEdge.toLocaleString()}** credits（${ring.cycle.length} 人參與）`,
            },
          ],
        });
      }
    })
    .catch((e) => {
      logger.error(`[SUSP-XFER] 活動偵測失敗: ${e?.message || e}`);
    });
}

