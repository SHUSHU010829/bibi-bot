import type { Client } from "discord.js";
import { coinSystem } from "../../config";
import * as itemAccess from "../marketplace/itemAccess";
import { raiseSuspicion } from "./suspiciousAlert";
import logger = require("../../utils/logger");

// 市集/拍賣反洗幣：記錄每筆成交單價樣本，並以「近期成交中位數」為合理價，
// 抓「買方明顯超額付款給賣方」的變相轉帳（樣本不足時退回 basePrice）。

export interface MedianResult {
  median: number | null;
  samples: number;
}

export interface ListingAssessment extends MedianResult {
  usingMedian: boolean;
  ratio: number | null;
  overpay: number | null;
  wouldFlag: boolean;
  overpayRatio: number;
  medianDays: number;
}

/** creator_gives：發起方付出價值遠高於換得；fulfiller_gives：接單方付出遠高於換得 */
export type SwapDirection = "creator_gives" | "fulfiller_gives";

export interface SwapAssessment {
  giveValue: number;
  wantValue: number;
  ratio: number | null;
  diff: number | null;
  wouldFlag: boolean;
  direction: SwapDirection | null;
  overpayRatio: number;
  usingMedian: boolean;
  medianDays: number;
  giveSamples: number;
  wantSamples: number;
}

function cfg() {
  return coinSystem?.marketAntiLaundering || {};
}

function median(nums: number[]): number | null {
  if (!nums.length) return null;
  const s = [...nums].sort((a, b) => a - b);
  const mid = Math.floor(s.length / 2);
  return s.length % 2 ? s[mid] : (s[mid - 1] + s[mid]) / 2;
}

export async function medianUnitPrice(
  client: Client,
  guildId: string,
  itemType: string,
  itemKey: string,
): Promise<MedianResult> {
  const col = client.marketSalesCollection;
  if (!col) return { median: null, samples: 0 };
  const days = cfg().medianDays ?? 30;
  const since = new Date(Date.now() - days * 86400000);
  const docs = await col
    .find(
      { guildId, item_type: itemType, item_key: itemKey, settledAt: { $gte: since } },
      { projection: { unitPrice: 1 }, sort: { settledAt: -1 }, limit: 200 },
    )
    .toArray()
    .catch(() => []);
  const prices = docs.map((d) => d.unitPrice).filter((n): n is number => typeof n === "number" && n > 0);
  return { median: median(prices), samples: prices.length };
}

// 上架前的行情/風險評估（唯讀，不記錄樣本）：用「近期成交中位」判斷單價偏離程度，
// 並沿用反洗幣同一組閾值，預測「若以此價成交是否會被判定為變相轉帳」。
export async function assessListingPrice(
  client: Client,
  {
    guildId,
    itemType,
    itemKey,
    unitPrice,
    qty,
  }: { guildId: string; itemType: string; itemKey: string; unitPrice: number; qty: number },
): Promise<ListingAssessment> {
  const { median: med, samples } = await medianUnitPrice(client, guildId, itemType, itemKey);
  const minSamples = cfg().minSamples ?? 5;
  const usingMedian = samples >= minSamples && med !== null && med > 0;
  const overpayRatio = cfg().overpayRatio ?? 5;
  const overpayAbs = cfg().overpayAbs ?? 30000;
  let ratio: number | null = null;
  let overpay: number | null = null;
  let wouldFlag = false;
  if (usingMedian && med !== null && unitPrice > 0 && qty > 0) {
    ratio = unitPrice / med;
    overpay = Math.round(unitPrice * qty - med * qty);
    wouldFlag = cfg().enabled !== false && ratio >= overpayRatio && overpay >= overpayAbs;
  }
  return {
    median: med,
    samples,
    usingMedian,
    ratio,
    overpay,
    wouldFlag,
    overpayRatio,
    medianDays: cfg().medianDays ?? 30,
  };
}

// 成交後呼叫（非阻塞）：先比對參考價偵測溢價，再記錄本次樣本。
export function recordAndCheck(
  client: Client,
  sale: {
    guildId: string;
    itemType: string;
    itemKey: string;
    qty: number;
    unitPrice: number;
    totalPaid: number;
    buyerId: string;
    sellerId: string;
    listingType: string;
  },
): void {
  Promise.resolve()
    .then(async () => {
      const col = client.marketSalesCollection;
      if (!col) return;
      const { guildId, itemType, itemKey, qty, unitPrice, totalPaid, buyerId, sellerId, listingType } = sale;
      if (!guildId || !itemType || !itemKey || !(qty > 0) || !(unitPrice > 0)) return;

      if (cfg().enabled !== false && buyerId && sellerId && buyerId !== sellerId) {
        const { median: med, samples } = await medianUnitPrice(client, guildId, itemType, itemKey);
        const minSamples = cfg().minSamples ?? 5;
        const usingMedian = samples >= minSamples && med !== null && med > 0;
        // 樣本不足時不判定：basePrice（NPC 基礎價）常遠低於玩家市場行情，
        // 拿它當參考價會把正常成交誤判成洗幣。只信任「真實成交中位數」路徑。
        const ref = usingMedian && med !== null ? med : 0;
        if (ref > 0) {
          const ratio = unitPrice / ref;
          const overpay = Math.round(totalPaid - ref * qty);
          const overpayRatio = cfg().overpayRatio ?? 5;
          const overpayAbs = cfg().overpayAbs ?? 30000;
          if (ratio >= overpayRatio && overpay >= overpayAbs) {
            const label = itemAccess.itemLabel(itemType, itemKey, qty);
            const refKind = `近 ${cfg().medianDays ?? 30} 天中位`;
            await raiseSuspicion(client, {
              guildId,
              kind: "market",
              users: [buyerId, sellerId],
              description: `買方 <@${buyerId}> 以高價向賣方 <@${sellerId}> 買入（${listingType}），疑似變相轉帳。`,
              fields: [
                {
                  name: label,
                  value: `單價 **${Math.round(unitPrice).toLocaleString()}**（${refKind}價 ${Math.round(ref).toLocaleString()}，約 ${ratio.toFixed(1)} 倍）`,
                },
                { name: "溢付金額", value: `**${overpay.toLocaleString()}** credits` },
              ],
            });
          }
        }
      }

      await col
        .insertOne({
          guildId,
          item_type: itemType,
          item_key: itemKey,
          qty,
          unitPrice,
          totalPaid,
          buyerId,
          sellerId,
          listingType,
          settledAt: new Date(),
        })
        .catch(() => {});
    })
    .catch((e) => logger.error(`[MKT-LAUNDER] 偵測失敗: ${e?.message || e}`));
}

// 物物交換：估兩邊總價值，偵測「嚴重不對等」的變相贈與／轉帳。
// 參考價優先用「近期成交中位數」——但兩邊都要有足夠樣本才採用（避免一邊中位、一邊
// 基礎價混用而誤判）；只要有一邊樣本不足，兩邊一起退回系統基礎價（相對衡量仍公允）。
export async function assessSwapValue(
  client: Client,
  {
    guildId,
    giveType,
    giveKey,
    giveQty,
    wantType,
    wantKey,
    wantQty,
  }: {
    guildId: string;
    giveType: string;
    giveKey: string;
    giveQty: number;
    wantType: string;
    wantKey: string;
    wantQty: number;
  },
): Promise<SwapAssessment> {
  const minSamples = cfg().minSamples ?? 5;
  const gMed = await medianUnitPrice(client, guildId, giveType, giveKey);
  const wMed = await medianUnitPrice(client, guildId, wantType, wantKey);
  const bothMedian =
    gMed.samples >= minSamples && gMed.median !== null && gMed.median > 0 &&
    wMed.samples >= minSamples && wMed.median !== null && wMed.median > 0;
  const giveUnit = bothMedian && gMed.median !== null ? gMed.median : itemAccess.basePrice(giveType, giveKey);
  const wantUnit = bothMedian && wMed.median !== null ? wMed.median : itemAccess.basePrice(wantType, wantKey);
  const giveValue = giveUnit * (giveQty || 0);
  const wantValue = wantUnit * (wantQty || 0);
  const overpayRatio = cfg().overpayRatio ?? 5;
  const overpayAbs = cfg().overpayAbs ?? 30000;
  let ratio: number | null = null;
  let diff: number | null = null;
  let wouldFlag = false;
  let direction: SwapDirection | null = null;
  if (giveValue > 0 && wantValue > 0) {
    if (giveValue >= wantValue) { ratio = giveValue / wantValue; diff = giveValue - wantValue; direction = "creator_gives"; }
    else { ratio = wantValue / giveValue; diff = wantValue - giveValue; direction = "fulfiller_gives"; }
    wouldFlag = cfg().enabled !== false && ratio >= overpayRatio && diff >= overpayAbs;
  }
  return {
    giveValue, wantValue, ratio, diff, wouldFlag, direction, overpayRatio,
    usingMedian: bothMedian, medianDays: cfg().medianDays ?? 30,
    giveSamples: gMed.samples, wantSamples: wMed.samples,
  };
}

// 物物交換成交後呼叫（非阻塞）：價值嚴重不對等時向管理員回報疑似變相轉帳。
// give/want 傳「本次成交的實際數量」（分批成交時只判本批）。
export function checkSwapTransfer(
  client: Client,
  {
    guildId,
    creatorId,
    fulfillerId,
    giveType,
    giveKey,
    giveQty,
    wantType,
    wantKey,
    wantQty,
  }: {
    guildId: string;
    creatorId: string;
    fulfillerId: string;
    giveType: string;
    giveKey: string;
    giveQty: number;
    wantType: string;
    wantKey: string;
    wantQty: number;
  },
): void {
  Promise.resolve()
    .then(async () => {
      if (cfg().enabled === false) return;
      if (!guildId || !creatorId || !fulfillerId || creatorId === fulfillerId) return;
      const a = await assessSwapValue(client, { guildId, giveType, giveKey, giveQty, wantType, wantKey, wantQty });
      if (!a.wouldFlag || a.ratio === null || a.diff === null) return;
      // 付出價值遠高於換得的一方＝把價值轉出者；另一方＝受益者
      const [payer, payee] = a.direction === "creator_gives" ? [creatorId, fulfillerId] : [fulfillerId, creatorId];
      const giveLabel = itemAccess.itemLabel(giveType, giveKey, giveQty);
      const wantLabel = itemAccess.itemLabel(wantType, wantKey, wantQty);
      await raiseSuspicion(client, {
        guildId,
        kind: "market",
        users: [creatorId, fulfillerId],
        description: `物物交換價值嚴重不對等（約 ${a.ratio.toFixed(1)} 倍），<@${payer}> 疑似變相把價值轉給 <@${payee}>。`,
        fields: [
          { name: "發起方付出", value: `${giveLabel}（估值 ${Math.round(a.giveValue).toLocaleString()}）` },
          { name: "換得", value: `${wantLabel}（估值 ${Math.round(a.wantValue).toLocaleString()}）` },
          { name: "價值差", value: `**${Math.round(a.diff).toLocaleString()}** credits` },
        ],
      });
    })
    .catch((e) => logger.error(`[MKT-LAUNDER] swap 偵測失敗: ${e?.message || e}`));
}
