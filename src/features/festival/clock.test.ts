import { test, mock } from "node:test";
import assert from "node:assert/strict";
import * as clock from "./clock";

const realTime = (iso: string) => {
  const ms = clock.parseLocal(iso);
  mock.method(Date, "now", () => ms);
};

test("忘記撥回時鐘：真實時間進入檔期就回到正式資料，結束後也不會變回試玩", (t) => {
  t.after(() => {
    clock.resetClock();
    mock.restoreAll();
  });
  realTime("2027-02-04T12:00:00");
  clock.simulateAt(clock.parseLocal("2027-02-08T20:00:00"));
  assert.equal(clock.seasonId("nian"), "nian_test");
  realTime("2027-02-05T00:00:00");
  assert.equal(clock.seasonId("nian"), "nian");
  assert.equal(clock.now(), clock.parseLocal("2027-02-05T00:00:00"));
  realTime("2027-03-01T00:00:00");
  assert.equal(clock.isSimulated(), false);
});

test("檔期中和結束後補結算的 3 天內都算進行中", () => {
  assert.equal(clock.isLivePeriod(clock.parseLocal("2027-02-04T23:59:00")), false);
  assert.equal(clock.isLivePeriod(clock.parseLocal("2027-02-21T00:00:00")), true);
  assert.equal(clock.isLivePeriod(clock.parseLocal("2027-02-24T00:00:00")), false);
});
