import { test } from "node:test";
import assert from "node:assert/strict";
import { setTimeout as sleep } from "node:timers/promises";
import { withUserLock } from "./userLock";

test("同一個 key 依序執行，前一個失敗不影響下一個", async () => {
  const log: string[] = [];
  const task = (name: string, fail = false) => async () => {
    log.push(`${name} 開始`);
    await sleep(5);
    log.push(`${name} 結束`);
    if (fail) throw new Error(name);
    return name;
  };
  const results = await Promise.allSettled([withUserLock("k", task("a", true)), withUserLock("k", task("b"))]);
  assert.deepEqual(log, ["a 開始", "a 結束", "b 開始", "b 結束"]);
  assert.equal(results[0].status, "rejected");
  assert.deepEqual(results[1], { status: "fulfilled", value: "b" });
});
