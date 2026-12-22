import { mining, farming, fishing } from "../../config";
import type { BarterItemType } from "../../types/db";

export const TYPES: BarterItemType[] = ["ore", "crop", "fish"];

export interface BarterItemDef {
  type: BarterItemType;
  key: string;
  name: string;
  emoji: string;
  price: number;
}

export interface BarterChoice {
  name: string;
  value: string;
}

export function getItemDef(type: string, key: string): BarterItemDef | null {
  if (type === "ore") {
    const def = mining?.ores?.[key as keyof typeof mining.ores];
    if (!def) return null;
    return { type, key, name: def.name, emoji: def.emoji || "⛏️", price: def.price || 0 };
  }
  if (type === "crop") {
    const def = farming?.crops?.[key as keyof typeof farming.crops];
    const price = farming?.sellPrices?.[key as keyof typeof farming.sellPrices];
    if (!def || price == null) return null;
    return { type, key, name: def.name, emoji: def.emoji || "🌱", price };
  }
  if (type === "fish") {
    const def = fishing?.fish?.[key as keyof typeof fishing.fish];
    if (!def) return null;
    return { type, key, name: def.name, emoji: def.emoji || "🐟", price: def.price || 0 };
  }
  return null;
}

export function listAll(): BarterChoice[] {
  const out: BarterChoice[] = [];
  for (const key of Object.keys(mining?.ores || {})) {
    const def = getItemDef("ore", key);
    if (def) out.push({ name: `⛏️ ${def.name}`, value: `ore:${key}` });
  }
  for (const key of Object.keys(farming?.crops || {})) {
    const def = getItemDef("crop", key);
    if (def) out.push({ name: `🌱 ${def.name}`, value: `crop:${key}` });
  }
  for (const key of Object.keys(fishing?.fish || {})) {
    const def = getItemDef("fish", key);
    if (def) out.push({ name: `🐟 ${def.name}`, value: `fish:${key}` });
  }
  return out;
}

// Discord 的 addChoices / autocomplete 上限 25，需要完整清單時改用 listAll()。
export function listAllChoices(): BarterChoice[] {
  return listAll().slice(0, 25);
}

export function parseChoice(value: unknown): { type: BarterItemType; key: string } | null {
  if (typeof value !== "string" || !value.includes(":")) return null;
  const [type, key] = value.split(":");
  if (!TYPES.includes(type as BarterItemType)) return null;
  return { type: type as BarterItemType, key };
}
