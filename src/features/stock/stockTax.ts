import type { Client } from "discord.js";
import { stockSystem } from "../../config";
import * as treasuryService from "./treasuryService";

interface TaxCfg {
  sellTaxRate?: number;
  dayTradeTaxRate?: number;
  dividendTaxRate?: number;
}

function taxCfg(): TaxCfg {
  return (stockSystem?.tax || {}) as TaxCfg;
}

function calcSellTax(proceeds: number | null | undefined): number {
  const rate = taxCfg().sellTaxRate ?? 0;
  return Math.max(0, Math.floor((proceeds || 0) * rate));
}

function calcDayTradeTax(proceeds: number | null | undefined): number {
  const rate = taxCfg().dayTradeTaxRate ?? 0;
  return Math.max(0, Math.floor((proceeds || 0) * rate));
}

function calcDividendTax(payout: number | null | undefined): number {
  const rate = taxCfg().dividendTaxRate ?? 0;
  return Math.max(0, Math.floor((payout || 0) * rate));
}

// 玩家已被扣走全額 tax；其中 treasuryShare 記帳進國庫（其餘視為銷毀）。回傳實際入庫額。
async function routeToTreasury(client: Client, guildId: string, taxAmount: number): Promise<number> {
  if (!(taxAmount > 0)) return 0;
  const cfg = stockSystem?.treasury;
  if (!cfg?.enabled) return 0;
  const share = cfg.treasuryShare ?? 0.5;
  const toTreasury = Math.floor(taxAmount * share);
  if (toTreasury > 0) {
    await treasuryService.addToTreasury(client, guildId, toTreasury).catch(() => {});
  }
  return toTreasury;
}

export { calcSellTax, calcDayTradeTax, calcDividendTax, routeToTreasury };
