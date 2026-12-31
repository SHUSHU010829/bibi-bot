// 職業的讀寫：選職業、天賦、經驗、製作與遠征道具庫存。
import type { Client } from "discord.js";
import { DateTime } from "luxon";
import { town } from "../../../config";
import type { GearKey, JobKey } from "../../../types/db";
import type { MemberLike } from "../../../utils/memberRoles";
import grantCoins = require("../../economy/grantCoins");
import * as gameTitleService from "../../gameTitles/gameTitleService";
import { getOrCreate } from "../../mining/miningProfile";
import logger = require("../../../utils/logger");
import { quotaKey, withUserLock } from "../../../utils/userLock";
import * as apService from "../apService";
import { currentWeek } from "../roles";
import { unlocks } from "../unlocks";
import { fieldLabel } from "../sortie/labels";
import {
  availableTalents,
  cfg,
  hasTalent,
  jobState,
  levelFromXp,
  perks,
  startingLevel,
  xpForLevel,
  JOBS,
  type JobState,
} from "./jobRules";

export interface JobActor {
  userId: string;
  guildId: string;
  member?: MemberLike;
  username?: string;
}

export interface Problem {
  title: string;
  detail: string;
  hint: string;
}

type Result<T = object> = ({ ok: true } & T) | { ok: false; problem: Problem };

const fail = (title: string, detail: string, hint: string) => ({ ok: false as const, problem: { title, detail, hint } });
const n = (v: number) => v.toLocaleString();

export async function getState(client: Client, userId: string, guildId: string): Promise<JobState> {
  const profile = await client.townProfilesCollection?.findOne({ userId, guildId });
  return jobState(profile);
}

export const isMonday = (now = Date.now()) => DateTime.fromMillis(now).setZone(town.timezone).weekday === 1;

async function lifetimeCount(client: Client, userId: string, guildId: string, job: JobKey): Promise<number> {
  if (job === "merchant") {
    const work = await client.workProfilesCollection.findOne({ userId, guildId });
    return work?.work_count_total || 0;
  }
  const mining = await getOrCreate(client, userId, guildId);
  const field = { artisan: "mine_count_total", chef: "fish_count_total", adventurer: "dungeon_count" } as const;
  return (mining[field[job]] as number | undefined) || 0;
}

// 先查餘額再扣款，同一人的扣款要排隊
export const chooseJob = (client: Client, actor: JobActor, job: JobKey) =>
  withUserLock(quotaKey(actor.guildId, actor.userId), () => switchJob(client, actor, job));

async function switchJob(client: Client, actor: JobActor, job: JobKey): Promise<Result<{ fee: number }>> {
  const { userId, guildId } = actor;
  if (!cfg().enabled || !(job in JOBS)) return fail("沒有這個職業", "請從選單重新選。", "打 /鎮 重開。");
  if (!(await unlocks(client, userId, guildId)).job) {
    return fail("職業還沒開放給你", `加入第 ${town.unlock.jobDay} 天起可以選職業。`, "先出勤熟悉一下。");
  }
  const profile = await apService.getOrCreateTownProfile(client, userId, guildId);
  if (profile.job === job) return fail("你已經是這個職業", `目前就是${JOBS[job].name}。`, "想換的話選別的。");

  const fee = profile.job && !isMonday() ? cfg().switchFee : 0;
  if (fee > 0) {
    const balance = (await client.userCoinsCollection.findOne({ userId, guildId }))?.totalCoins || 0;
    if (balance < fee) {
      return fail("逼幣不夠", `週中換職業要 ${n(fee)}，目前 ${n(balance)}。`, "週一可以免費換。");
    }
  }
  const set: Record<string, unknown> = { job, updatedAt: new Date() };
  if (!profile.jobs?.[job]) {
    const level = startingLevel(job, await lifetimeCount(client, userId, guildId, job));
    set[`jobs.${job}`] = { xp: xpForLevel(level), talents: [] };
  }
  // 以舊職業當條件，連點不會扣兩次
  const res = await client.townProfilesCollection.updateOne(
    { userId, guildId, job: profile.job ?? { $exists: false } } as never,
    { $set: set },
  );
  if (!res.modifiedCount) return fail("剛剛同時有別的操作", "職業沒有換。", "請再選一次。");
  if (fee > 0) {
    const paid = await grantCoins(client, {
      userId,
      guildId,
      username: actor.username,
      member: actor.member,
      amount: -fee,
      source: "town_job_switch",
      meta: { job },
    });
    if (!paid) {
      await client.townProfilesCollection.updateOne({ userId, guildId }, { $set: { job: profile.job } });
      return fail("扣款失敗", "職業沒有換，逼幣沒有被扣走。", "請再試一次。");
    }
  }
  return { ok: true, fee };
}

export async function chooseTalent(client: Client, userId: string, guildId: string, id: string): Promise<boolean> {
  const state = await getState(client, userId, guildId);
  if (!state.job || !availableTalents(state.job, state.level, state.talents).some((x) => x.id === id)) return false;
  const res = await client.townProfilesCollection.updateOne(
    { userId, guildId, job: state.job, [`jobs.${state.job}.talents`]: { $size: state.talents.length } },
    { $push: { [`jobs.${state.job}.talents`]: id } } as never,
  );
  return res.modifiedCount > 0;
}

/**
 * 加職業經驗，受每週上限限制。only 有給的話，只有目前是這個職業才加。
 * 回傳升到的新等級（沒升級回 null）。失敗只記 log，不影響原本的動作。
 */
export async function addXp(
  client: Client,
  userId: string,
  guildId: string,
  amount: number,
  only?: JobKey,
): Promise<number | null> {
  try {
    for (let attempt = 0; attempt < 3; attempt += 1) {
      const profile = await client.townProfilesCollection.findOne({ userId, guildId });
      const job = profile?.job;
      if (!cfg().enabled || !job || (only && job !== only)) return null;
      const week = currentWeek();
      const earned = profile.job_xp_week === week ? profile.job_xp_earned || 0 : 0;
      const gain = Math.min(amount, cfg().weeklyXpCap - earned);
      if (gain <= 0) return null;
      const res = await client.townProfilesCollection.updateOne(
        {
          userId,
          guildId,
          job,
          ...(earned ? { job_xp_week: week, job_xp_earned: earned } : { job_xp_week: { $ne: week } }),
        },
        { $set: { job_xp_week: week, job_xp_earned: earned + gain }, $inc: { [`jobs.${job}.xp`]: gain } },
      );
      if (!res.modifiedCount) continue;
      const before = profile.jobs?.[job]?.xp || 0;
      const level = levelFromXp(before + gain).level;
      if (level === levelFromXp(before).level) return null;
      if (level >= cfg().maxLevel) {
        await gameTitleService.grant(client, { userId, guildId, titleId: "town_master", announce: false, source: "town_job" });
      }
      return level;
    }
  } catch (error) {
    logger.error(`job xp ${userId}: ${error}`);
  }
  return null;
}

export async function gearOf(client: Client, userId: string, guildId: string) {
  const profile = await apService.getOrCreateTownProfile(client, userId, guildId);
  return profile.gear || {};
}

export async function addGear(client: Client, userId: string, guildId: string, key: GearKey, qty: number): Promise<void> {
  await apService.getOrCreateTownProfile(client, userId, guildId);
  await client.townProfilesCollection.updateOne({ userId, guildId }, { $inc: { [`gear.${key}`]: qty } });
}

export async function takeGear(client: Client, userId: string, guildId: string, key: GearKey): Promise<boolean> {
  const res = await client.townProfilesCollection.updateOne(
    { userId, guildId, [`gear.${key}`]: { $gte: 1 } },
    { $inc: { [`gear.${key}`]: -1 } },
  );
  return res.modifiedCount > 0;
}

export const buyGear = (client: Client, actor: JobActor, key: "ration" | "toolbox") =>
  withUserLock(quotaKey(actor.guildId, actor.userId), () => purchaseGear(client, actor, key));

async function purchaseGear(client: Client, actor: JobActor, key: "ration" | "toolbox"): Promise<Result<{ price: number }>> {
  const { userId, guildId } = actor;
  if (!cfg().enabled || !town.expedition.enabled) return fail("遠征道具暫時不賣", "遠征目前關閉。", "開放後再來。");
  const price = cfg().npc[key];
  const balance = (await client.userCoinsCollection.findOne({ userId, guildId }))?.totalCoins || 0;
  if (balance < price) return fail("逼幣不夠", `需要 ${n(price)}，目前 ${n(balance)}。`, "先賺一些再來。");
  const paid = await grantCoins(client, {
    userId,
    guildId,
    username: actor.username,
    member: actor.member,
    amount: -price,
    source: "town_gear",
    meta: { key },
  });
  if (!paid) return fail("扣款失敗", "逼幣沒有被扣走。", "請再試一次。");
  await addGear(client, userId, guildId, key, 1);
  return { ok: true, price };
}

export type CraftKind = "bento" | "kit";

export interface CraftPlan {
  kind: CraftKind;
  /** 做得出來的東西；學了大鍋菜又學私房菜的廚師有兩種 */
  outputs: { gear: GearKey; qty: number }[];
  /** MiningProfiles 欄位路徑 → 需要、持有 */
  materials: { field: string; need: number; have: number }[];
  used: number;
  limit: number;
}

const fieldValue = (profile: unknown, field: string): number => {
  const [bag, key] = field.split(".");
  return (profile as Record<string, Record<string, number> | undefined>)[bag]?.[key] || 0;
};

export async function craftPlan(client: Client, userId: string, guildId: string): Promise<CraftPlan | null> {
  const [profile, mining] = await Promise.all([
    apService.getOrCreateTownProfile(client, userId, guildId),
    getOrCreate(client, userId, guildId),
  ]);
  const state = jobState(profile);
  if (state.job !== "chef" && state.job !== "artisan") return null;
  const craft = cfg().craft;
  const limit = craft.dailyBatches + (hasTalent(state, "prep") ? 1 : 0);
  const used = profile.craft_date === apService.todayKey() ? profile.craft_count || 0 : 0;
  const material = (field: string, need: number) => ({ field, need, have: fieldValue(mining, field) });

  if (state.job === "artisan") {
    return {
      kind: "kit",
      outputs: [{ gear: "kit", qty: craft.kitYield * (hasTalent(state, "deft") ? 2 : 1) }],
      materials: Object.entries(craft.kitMaterials).map(([key, need]) => material(`backpack.${key}`, need)),
      used,
      limit,
    };
  }
  const discount = hasTalent(state, "saver") ? 1 - perks().thriftyFishDiscount : 1;
  const recipes = craft.bentoFish.map((r) => material(`fish_bag.${r.fish}`, Math.ceil(r.qty * discount)));
  // 用第一種湊得齊的魚
  const chosen = recipes.find((m) => m.have >= m.need) ?? recipes[0];
  const big = hasTalent(state, "big_pot");
  const fine = hasTalent(state, "private_dish");
  const outputs: CraftPlan["outputs"] = [];
  if (big || !fine) outputs.push({ gear: "bento", qty: big ? craft.bigPotYield : craft.bentoYield });
  if (fine) outputs.push({ gear: "fine", qty: craft.fineYield });
  return {
    kind: "bento",
    outputs,
    materials: [chosen],
    used,
    limit,
  };
}

export async function craft(
  client: Client,
  actor: JobActor,
  gear?: GearKey,
): Promise<Result<{ output: CraftPlan["outputs"][number] }>> {
  const { userId, guildId } = actor;
  const plan = await craftPlan(client, userId, guildId);
  if (!plan) return fail("這個職業不能製作", "只有廚師做便當、工匠做工具。", "在職業頁換職業。");
  if (plan.used >= plan.limit) {
    return fail("今天做完了", `每天 ${plan.limit} 次，今天已經 ${plan.used} 次。`, "明天再來。");
  }
  const output = plan.outputs.find((o) => o.gear === gear) ?? plan.outputs[0];
  const missing = plan.materials.filter((m) => m.have < m.need);
  if (missing.length) {
    return fail(
      "材料不足",
      missing.map((m) => `${fieldLabel(m.field)}：需要 ${m.need}，目前 ${m.have}`).join("\n"),
      plan.kind === "bento" ? "先去水域出勤抓魚。" : "怪物黏液只有地城掉，可以找冒險者。",
    );
  }
  const today = apService.todayKey();
  const slot = await client.townProfilesCollection.updateOne(
    plan.used
      ? { userId, guildId, craft_date: today, craft_count: plan.used }
      : { userId, guildId, $or: [{ craft_date: { $ne: today } }, { craft_count: 0 }] },
    { $set: { craft_date: today, craft_count: plan.used + 1 } },
  );
  if (!slot.modifiedCount) return fail("剛剛同時有別的操作", "沒有扣材料。", "請再按一次。");

  const filter: Record<string, unknown> = { userId, guildId };
  const inc: Record<string, number> = {};
  for (const m of plan.materials) {
    filter[m.field] = { $gte: m.need };
    inc[m.field] = -m.need;
  }
  const debit = await client.miningProfilesCollection.updateOne(filter, { $inc: inc });
  if (!debit.modifiedCount) {
    await client.townProfilesCollection.updateOne({ userId, guildId, craft_date: today }, { $inc: { craft_count: -1 } });
    return fail("材料不足", "材料剛剛被用掉了。", "補齊再做。");
  }
  await addGear(client, userId, guildId, output.gear, output.qty);
  await addXp(client, userId, guildId, cfg().xp.craft);
  return { ok: true, output };
}
