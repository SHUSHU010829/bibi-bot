// 手續費與設定的純函式。原本放在 barterService，但 barterView 需要 computeFee / cfg
// 來畫按鈕金額，而 barterService 又要 barterView 來組成交通知 DM，形成循環依賴
// （舊版靠函式內 lazy require 繞過）。抽出這一層之後兩邊都只依賴這裡，循環消失。
import { barter } from "../../config";
import type { BarterItemDef } from "./itemCatalog";

type BarterConfig = Partial<typeof barter>;

export function cfg(): BarterConfig {
  return barter || {};
}

export function totalValue(
  offerDef: Pick<BarterItemDef, "price">,
  offerQty: number,
  wantDef: Pick<BarterItemDef, "price">,
  wantQty: number,
): number {
  return (offerDef.price || 0) * offerQty + (wantDef.price || 0) * wantQty;
}

export function computeFee(
  offerDef: Pick<BarterItemDef, "price">,
  offerQty: number,
  wantDef: Pick<BarterItemDef, "price">,
  wantQty: number,
): number {
  const value = totalValue(offerDef, offerQty, wantDef, wantQty);
  return Math.max(0, Math.floor(value * (cfg().feeRate ?? 0.01)));
}
