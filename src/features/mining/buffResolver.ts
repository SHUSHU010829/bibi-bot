import { mining } from "../../config";
import * as twitchPerks from "./twitchPerks";
import type { TwitchTierKey } from "./twitchPerks";
import * as eventEngine from "../event/eventEngine";
import * as roleCdPerks from "../buff/roleCdPerks";
import { getFoodLuckBonus } from "../fishing/cookService";
import type { MiningProfile } from "../../types/db";
import type { MemberLike } from "../../utils/memberRoles";

export interface PickaxeDef {
  name: string;
  emoji: string;
  cdReductionMs: number;
  luckBonus: number;
  qtyBonus: number;
  durability: number | null;
}

export interface MiningBuffResolve {
  luckBonus: number;
  qtyBonus: number;
  actualCdMs: number;
  /** 以下六項都是「本次實際生效值」，供指令層顯示 */
  donationLuckBonus: number;
  eventLuckBonus: number;
  eventQtyBonus: number;
  twitchLuckBonus: number;
  twitchTierKey: TwitchTierKey | null;
  roleCdMs: number;
  foodLuckBonus: number;
  consume: { usePotion: boolean };
}

// profile.pickaxe 來自 DB，不保證還在 config 裡（例如改版下架某把鎬子），所以查表要容錯。
const pickaxeDef = (id: string): PickaxeDef =>
  (mining.pickaxes as Record<string, PickaxeDef | undefined>)[id] || mining.pickaxes.wood;

// 整合鎬子 / 幸運藥水 / Twitch 訂閱者權益 / 贊助身分組 / 伺服器加成。
// CD 縮短券改為冷卻中於 /背包 主動使用（見 mineService.useCdTicket），不在挖礦時自動消耗。
export function resolve(profile: MiningProfile, member: MemberLike): MiningBuffResolve {
  const pdef = pickaxeDef(profile.pickaxe);

  let luckBonus = pdef.luckBonus;
  let qtyBonus = pdef.qtyBonus;
  let cdMs = mining.cooldownMs - pdef.cdReductionMs;

  // 幸運藥水：持有次數 > 0 時自動生效並消耗一次
  const usePotion = profile.luck_potion_uses > 0;
  if (usePotion) luckBonus += mining.luckPotionBonus;

  // luck 全域上限：僅套用於鎬子 / 幸運藥水 / Twitch 權益的加總
  const cap = mining.luckCap;

  // Twitch 加入「前」的封頂值，用來換算訂閱實際生效的幸運加成
  const cappedBeforeTwitch = Math.min(luckBonus, cap);

  // Twitch 訂閱者權益：依 tier 加挖礦 luck（沿用訂閱角色 ID）。
  // 挖礦冷卻減免已改為每日免冷卻次數（見 freeMines.js）——固定分鐘數會與鎬子相加逼近
  // base（魔晶鎬 75 + T3 45 = 120），把重度訂閱者一路壓到冷卻下限。
  const perks = twitchPerks.resolvePerks(member);
  let twitchTierKey: TwitchTierKey | null = null;
  if (perks) {
    twitchTierKey = perks.tierKey;
    luckBonus += perks.miningLuckBonus;
  }

  // 身分組的挖礦冷卻固定減免（贊助 + 伺服器加成，與釣魚同一份判定）
  const roleCdMs = roleCdPerks.roleCdMs("mine", member);
  cdMs -= roleCdMs;

  // luck 全域上限
  if (luckBonus > cap) luckBonus = cap;

  // 訂閱在封頂後「實際生效」的幸運加成：被上限吃掉的部分不計
  // = 封頂後（鎬子+藥水+訂閱）- 封頂後（鎬子+藥水）
  const twitchLuckBonus = luckBonus - cappedBeforeTwitch;

  // 抖內 luck buff（永久 expiresAt=null，限時則需 > now）
  // 抖內加成獨立於上限之外，於封頂後額外疊加，故等級給多少實拿多少。
  // 三元是為了讓 NaN / 負數也歸零（舊實作靠 else 分支做同一件事）
  const rawDonationLuck = Number(profile.donation_luck_bonus || 0);
  let donationLuckBonus = rawDonationLuck > 0 ? rawDonationLuck : 0;
  if (donationLuckBonus > 0) {
    const exp = profile.donation_luck_expires_at;
    const stillValid = !exp || new Date(exp).getTime() > Date.now();
    if (stillValid) luckBonus += donationLuckBonus;
    else donationLuckBonus = 0;
  }

  // 限時活動加成（Phase S5）：與抖內同，獨立於 luckCap 之外於封頂後額外疊加，
  // 讓「加倍週末」等活動的加成可靠生效；數量加成直接累加。
  const eventLuckBonus = eventEngine.getMiningLuckBonus();
  if (eventLuckBonus > 0) luckBonus += eventLuckBonus;
  const eventQtyBonus = eventEngine.getMiningQtyBonus();
  if (eventQtyBonus > 0) qtyBonus += eventQtyBonus;

  // 食物 buff（Phase S4）：mine_luck / all_boost 類型，獨立於 luckCap 之外疊加。
  // uses_left 型 buff（章魚飯）的扣次數在 mineService 挖礦成功後才做，
  // resolve() 本身保持同步、無副作用。
  const foodLuckBonus = getFoodLuckBonus(profile);
  if (foodLuckBonus > 0) luckBonus += foodLuckBonus;

  return {
    luckBonus,
    qtyBonus,
    // CD 下限保護（避免負數 / 零）
    actualCdMs: Math.max(cdMs, 60 * 1000),
    donationLuckBonus,
    eventLuckBonus,
    eventQtyBonus,
    twitchLuckBonus,
    twitchTierKey,
    roleCdMs,
    foodLuckBonus,
    consume: { usePotion },
  };
}
