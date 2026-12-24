// 全體開放後才套用的舊系統調整。開放前一律回傳原值。
import { town } from "../../config";
import { isTownLive } from "./access";

/** 作物熟了之後多久腐壞 */
export const farmRotMs = (rotMs: number): number => (isTownLive() ? Math.max(rotMs, town.farm.minRotMs) : rotMs);

/** 活躍人數太少時，魔王的參戰人數與血量下限跟著降 */
export function bossFloor(activeCount: number): { minParticipants: number; minHp: number } | null {
  if (!isTownLive() || activeCount >= town.boss.smallActive) return null;
  return { minParticipants: town.boss.minParticipants, minHp: town.boss.minHp };
}

/** 冷卻取消後沒有用處的商品 */
const RETIRED_SHOP_TYPES = [
  "mining_cd_ticket",
  "mining_stamina_potion",
  "mining_stamina_potion_medium",
  "mining_stamina_potion_large",
];

export const isRetiredShopType = (type: string): boolean => isTownLive() && RETIRED_SHOP_TYPES.includes(type);
