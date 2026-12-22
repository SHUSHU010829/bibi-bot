// @ts-check
const { questSystem } = require("../../config");
const eventEngine = require("../event/eventEngine");

/**
 * 任務定義：config/quests.json 的 daily / weekly 條目，或 eventEngine 產生的限時任務。
 * 只有部分任務用得到的欄位一律 optional（例：早安任務才有 morning*）。
 * @typedef {{
 *   id: string;
 *   name: string;
 *   description: string;
 *   reward: number;
 *   target: number;
 *   period?: string;
 *   rewardItems?: Record<string, number>;
 *   morningChannelId?: string;
 *   morningStartHour?: number;
 *   morningEndHour?: number;
 *   spawnChance?: number;
 *   condition?: { type: string };
 *   eventId?: string;
 *   eventName?: string;
 * }} QuestDef
 */

/** @returns {QuestDef[]} */
const dailyQuests = () => questSystem?.daily || [];
/** @returns {QuestDef[]} */
const weeklyQuests = () => questSystem?.weekly || [];
// 限時活動限定任務（Phase S5）：僅取生效中活動，period 已標成 `evt-<id>`。
const eventQuests = () => eventEngine.getEventQuests();

const allQuests = () => [
  ...dailyQuests().map((q) => ({ ...q, period: "daily" })),
  ...weeklyQuests().map((q) => ({ ...q, period: "weekly" })),
  ...eventQuests(),
];

/** @returns {QuestDef | null} */
const getQuestById = (id) => {
  for (const q of dailyQuests()) {
    if (q.id === id) return { ...q, period: "daily" };
  }
  for (const q of weeklyQuests()) {
    if (q.id === id) return { ...q, period: "weekly" };
  }
  const ev = eventEngine.getEventQuestById(id);
  if (ev) return ev; // 已帶 period: `evt-<id>`
  return null;
};

const isEnabled = () => questSystem?.enabled !== false;

module.exports = {
  dailyQuests,
  weeklyQuests,
  eventQuests,
  allQuests,
  getQuestById,
  isEnabled,
};
