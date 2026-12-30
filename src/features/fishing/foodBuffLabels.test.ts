import { test } from "node:test";
import assert from "node:assert/strict";
import { fishing } from "../../config";
import { foodBuffValueDesc } from "./cookService";
import { buffShortDesc } from "./foodBagView";
import type { FoodBuffType } from "../../types/db";

// 開鎮後文字會換成出勤加成，這裡測的是開鎮前
process.env.TOWN_OPEN_AT = "never";

// config/fishing.json 的食譜實際用到的 buff 類型（這張清單不用手維護）。
function configBuffTypes(): string[] {
  const recipes = fishing?.recipes || {};
  const types = new Set<string>();
  for (const r of Object.values(recipes) as { buff?: { type?: string }; coalBuff?: { type?: string } }[]) {
    if (r.buff?.type) types.add(r.buff.type);
    if (r.coalBuff?.type) types.add(r.coalBuff.type);
  }
  return [...types].sort();
}

test("config 用到的每一種 buff 類型都有中文說明，不會印出英文 key", () => {
  const types = configBuffTypes();
  assert.ok(types.length >= 9, `config 的 buff 類型只有 ${types.length} 種？`);
  for (const t of types) {
    const desc = foodBuffValueDesc(t, 0.2);
    assert.notEqual(desc, t, `${t} 直接印出英文 key`);
    assert.notEqual(desc, "未知的食物效果", `${t} 沒有對應的中文說明`);
    assert.doesNotMatch(desc, /[a-z]+_[a-z]/, `${t} 的說明裡還有 snake_case：${desc}`);
  }
});

test("每一種 buff 類型的說明文字", () => {
  const cases: [FoodBuffType, number, string][] = [
    ["work_income", 0.25, "打工收入 +25%"],
    ["dungeon_atk", 12, "地下城 ATK +12"],
    ["dungeon_def", 10, "地下城 DEF +10"],
    ["dungeon_hp_max", 30, "地下城 HP 上限 +30"],
    ["mine_luck", 0.12, "挖礦幸運 +12%"],
    ["all_boost", 0.1, "全屬性 +10%"],
    ["fish_fortune", 0.08, "釣魚成功率 +8% ・ 稀有度提升"],
    ["fish_haste", 0.15, "釣魚冷卻 -15%"],
    ["farm_yield", 0.25, "農場收成 +25%"],
  ];
  for (const [type, value, expected] of cases) {
    assert.equal(foodBuffValueDesc(type, value), expected, type);
  }
});

test("缺少 value 不會印出 NaN", () => {
  for (const bad of [undefined, null, NaN, "" as unknown as number]) {
    const desc = foodBuffValueDesc("work_income", bad as number);
    assert.equal(desc, "打工收入 +0%");
    assert.doesNotMatch(desc, /NaN/);
  }
  assert.equal(foodBuffValueDesc("dungeon_atk", undefined), "地下城 ATK +0");
});

test("認不得的 type 不印英文 key", () => {
  for (const t of ["nope", "some_new_buff", "", undefined, null]) {
    assert.equal(foodBuffValueDesc(t, 0.5), "未知的食物效果");
  }
});

test("foodBagView.buffShortDesc 與共用表同一份（不再各寫一份）", () => {
  for (const t of configBuffTypes()) {
    for (const v of [0, 0.1, 12, undefined]) {
      assert.equal(buffShortDesc(t, v as number), foodBuffValueDesc(t, v as number), `${t}/${v}`);
    }
  }
});
