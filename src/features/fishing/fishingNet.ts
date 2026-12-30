// 撈網的效果與說明。開鎮前是每竿加成功率，開鎮後是整趟水域出勤多撈魚。
import { craft } from "../../config";
import { isTownLive } from "../town/access";

const MAX_EXTRA_CHANCE = 0.3;

export const netExtraChance = () => Math.min(craft.fishingNet.extraCatchChance, MAX_EXTRA_CHANCE);

const pct = (v: number) => `${Math.round(v * 100)}%`;

export const netUnit = () => (isTownLive() ? "趟" : "次");

export const netEffectText = () =>
  isTownLive()
    ? `水域出勤整趟有效，釣到魚時 ${pct(netExtraChance())} 機率多 1 條`
    : `+${pct(craft.fishingNet.successBonus)} 釣魚成功率`;
