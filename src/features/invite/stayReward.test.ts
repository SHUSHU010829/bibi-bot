import { test } from "node:test";
import assert from "node:assert/strict";
import type { InviteRecordDoc } from "../../types/db";
import { clawbackAmount, dueStage } from "./stayReward";

const ago = (days: number) => new Date(Date.now() - days * 86400000);
const active = (activeDays: number, hasAction = true) => ({ activeDays, hasAction });

test("滿 7 天且 3 天有活動發第一筆，滿 30 天且 8 天有活動發第二筆", () => {
  assert.equal(dueStage({ joinedAt: ago(6) }, active(5)), null);
  assert.equal(dueStage({ joinedAt: ago(8) }, active(2)), null);
  assert.equal(dueStage({ joinedAt: ago(8) }, active(3)), "first");
  assert.equal(dueStage({ joinedAt: ago(8) }, active(8, false)), null);
  assert.equal(dueStage({ joinedAt: ago(20), firstPaidAt: ago(10) }, active(9)), null);
  assert.equal(dueStage({ joinedAt: ago(31), firstPaidAt: ago(10) }, active(8)), "second");
  assert.equal(dueStage({ joinedAt: ago(40), firstPaidAt: ago(30), secondPaidAt: ago(5) }, active(20)), null);
});

test("第二筆發出前離開收回第一筆，舊紀錄照舊規則", () => {
  const record = (over: Partial<InviteRecordDoc>) => ({ joinedAt: ago(20), rewardGranted: 1000, ...over }) as InviteRecordDoc;
  assert.equal(clawbackAmount(record({ plan: 2, firstPaidAt: ago(5) })), 1000);
  assert.equal(clawbackAmount(record({ plan: 2, rewardGranted: 3000, firstPaidAt: ago(15), secondPaidAt: ago(1) })), 0);
  assert.equal(clawbackAmount(record({ plan: 2, rewardGranted: 0 })), 0);
  assert.equal(clawbackAmount(record({ joinedAt: ago(5), rewardGranted: 4000 })), 4000);
  assert.equal(clawbackAmount(record({ joinedAt: ago(20), rewardGranted: 4000 })), 0);
});
