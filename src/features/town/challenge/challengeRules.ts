// 挑戰出勤的骰子：下一步的分數與翻車率先擲好給玩家看，再決定要不要走。
import { town } from "../../../config";

export function rollStep(depth: number, random: () => number = Math.random): { points: number; risk: number } {
  const c = town.challenge;
  const spread = (jitter: number) => (random() * 2 - 1) * jitter;
  const risk = Math.min(c.riskMax, Math.max(0, c.riskBase + c.riskPerDepth * depth + spread(c.riskJitter)));
  const points = Math.round((c.pointsBase + c.pointsPerDepth * depth) * (1 + spread(c.pointsJitter)));
  return { points, risk };
}
