// 挑戰出勤：不花行動力、不給物資，只比本週單趟最高分。
import type { Client } from "discord.js";
import { town } from "../../../config";
import type { ChallengeState } from "../../../types/db/town";
import * as apService from "../apService";
import { currentWeek } from "../roles";
import { rollStep } from "./challengeRules";

const fresh = (week: string): ChallengeState => ({ week, used: 0, best: 0, run: null });

export async function getState(client: Client, userId: string, guildId: string): Promise<ChallengeState> {
  const week = currentWeek();
  const profile = await apService.getOrCreateTownProfile(client, userId, guildId);
  const old = profile.challenge;
  if (old?.week === week) return old;
  await client.townProfilesCollection.updateOne(
    { userId, guildId, "challenge.week": { $ne: week } },
    { $set: { challenge: fresh(week), ...(old ? { challenge_last: { week: old.week, best: old.best } } : {}) } },
  );
  return (await apService.getOrCreateTownProfile(client, userId, guildId)).challenge || fresh(week);
}

export async function start(client: Client, userId: string, guildId: string): Promise<boolean> {
  const state = await getState(client, userId, guildId);
  const res = await client.townProfilesCollection.updateOne(
    { userId, guildId, "challenge.week": state.week, "challenge.run": null, "challenge.used": { $lt: town.challenge.weeklyRuns } },
    { $inc: { "challenge.used": 1 }, $set: { "challenge.run": { score: 0, depth: 0, ...rollStep(0) } } },
  );
  return res.modifiedCount > 0;
}

/** 按鈕帶著畫面上的趟次與深度，過期畫面與連點都不會生效 */
const runFilter = (userId: string, guildId: string, used: number, depth: number) => ({
  userId,
  guildId,
  "challenge.week": currentWeek(),
  "challenge.used": used,
  "challenge.run.depth": depth,
});

export type StepResult = { ok: false } | { ok: true; failed: boolean; lost: number };

export async function deeper(
  client: Client,
  userId: string,
  guildId: string,
  used: number,
  depth: number,
  random: () => number = Math.random,
): Promise<StepResult> {
  const run = (await getState(client, userId, guildId)).run;
  if (!run || run.depth !== depth) return { ok: false };
  const failed = random() < run.risk;
  const res = await client.townProfilesCollection.updateOne(runFilter(userId, guildId, used, depth), {
    $set: {
      "challenge.run": failed ? null : { score: run.score + run.points, depth: depth + 1, ...rollStep(depth + 1, random) },
    },
  });
  return res.modifiedCount ? { ok: true, failed, lost: run.score } : { ok: false };
}

export async function bank(client: Client, userId: string, guildId: string, used: number, depth: number) {
  const run = (await getState(client, userId, guildId)).run;
  if (!run || run.depth !== depth || depth === 0) return null;
  const res = await client.townProfilesCollection.updateOne(runFilter(userId, guildId, used, depth), {
    $set: { "challenge.run": null },
    $max: { "challenge.best": run.score },
  });
  return res.modifiedCount ? run.score : null;
}
