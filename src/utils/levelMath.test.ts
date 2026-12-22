import { test } from "node:test";
import assert from "node:assert/strict";
import { xpForLevel, getLevelProgress, randomInt } from "./levelMath";

test("xpForLevel：等級愈高需要的經驗愈多", () => {
  assert.equal(xpForLevel(0), 100);
  assert.equal(xpForLevel(1), 155);
  assert.equal(xpForLevel(10), 1100);
  for (let l = 0; l < 50; l++) {
    assert.ok(xpForLevel(l + 1) > xpForLevel(l), `level ${l}`);
  }
});

test("getLevelProgress：0 經驗是 Lv.0、進度 0", () => {
  assert.deepEqual(getLevelProgress(0), {
    level: 0,
    currentLevelXp: 0,
    xpToNextLevel: 100,
    progress: 0,
  });
});

test("getLevelProgress：剛好升級時進度歸零，不是 100%", () => {
  // 100 = xpForLevel(0)，剛好把 Lv.0 填滿
  const atBoundary = getLevelProgress(xpForLevel(0));
  assert.equal(atBoundary.level, 1);
  assert.equal(atBoundary.currentLevelXp, 0);
  assert.equal(atBoundary.progress, 0);

  // 差 1 點還不能升級
  const justBefore = getLevelProgress(xpForLevel(0) - 1);
  assert.equal(justBefore.level, 0);
  assert.equal(justBefore.currentLevelXp, 99);
});

test("getLevelProgress：累積經驗必定 = 前面所有等級的門檻 + 當前等級經驗", () => {
  for (const totalXp of [0, 1, 99, 100, 254, 255, 1000, 12345, 999999]) {
    const { level, currentLevelXp, xpToNextLevel, progress } =
      getLevelProgress(totalXp);
    let accum = 0;
    for (let l = 0; l < level; l++) accum += xpForLevel(l);
    assert.equal(accum + currentLevelXp, totalXp, `totalXp=${totalXp}`);
    assert.ok(currentLevelXp < xpToNextLevel, `totalXp=${totalXp} 未進位`);
    assert.ok(progress >= 0 && progress <= 1, `totalXp=${totalXp} 進度越界`);
  }
});

test("getLevelProgress：等級上限 999 的保護會生效且不會無限迴圈", () => {
  const huge = getLevelProgress(Number.MAX_SAFE_INTEGER);
  assert.equal(huge.level, 1000);
  assert.equal(huge.progress, 1);
});

test("randomInt：永遠落在閉區間內，min === max 時只會是那個值", () => {
  for (let i = 0; i < 500; i++) {
    const n = randomInt(3, 7);
    assert.ok(Number.isInteger(n) && n >= 3 && n <= 7, `got ${n}`);
  }
  assert.equal(randomInt(5, 5), 5);
});
