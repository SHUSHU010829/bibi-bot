import { test } from "node:test";
import assert from "node:assert/strict";
import type { AutocompleteInteraction } from "discord.js";
import {
  cleanupChoiceInput,
  buildChoices,
  filterChoices,
  respondChoices,
  resolveChoice,
  MAX_OPTIONS,
} from "./choiceInput";
import type { Choice } from "./choiceInput";

// 條件寫 `=== false` 而不是 `!r.ok`：strictNullChecks 還沒打開前，真假值窄化只窄得掉
// 成功支，要讀失敗支的 reason / candidates 必須用 === / !== 比較。
const resolved = (raw: unknown, options: Choice[], opts = {}) => {
  const r = resolveChoice(raw, options, opts);
  if (r.ok !== true) throw new Error(`期待解析成功：${JSON.stringify(r)}`);
  return r;
};

const rejected = (raw: unknown, options: Choice[], opts = {}) => {
  const r = resolveChoice(raw, options, opts);
  if (r.ok === true) throw new Error(`期待解析失敗：${JSON.stringify(r)}`);
  return r;
};

// 真實用法：倒數的「（還剩 N 天）」與 /給予 的「｜持有 N」都是顯示用尾巴。
// 注意兩者都寫半形括號 —— cleanup 會先做 NFKC，全形（）在 strip 之前就變成 ()。
const COUNTDOWN_STRIP = [/\(還剩[^)]*\)/g];

test("cleanupChoiceInput：emoji、全形括號、分隔符號都會被正規化掉", () => {
  assert.equal(cleanupChoiceInput("💎 鑽石鎬"), "鑽石鎬");
  assert.equal(cleanupChoiceInput("鑽石鎬（還剩 3 天）"), "鑽石鎬 還剩 3 天");
  assert.equal(cleanupChoiceInput("台積電｜持有 3 股"), "台積電 持有 3 股");
  assert.equal(cleanupChoiceInput("【公告】春酒"), "公告 春酒");
  assert.equal(cleanupChoiceInput("  多個   空白  "), "多個 空白");
  assert.equal(cleanupChoiceInput(null), "");
  // NFKC：全形英數會被折成半形，貼上全形輸入才命中得了半形 value
  assert.equal(cleanupChoiceInput("ＡＢＣ１２３"), "ABC123");
});

test("cleanupChoiceInput：strip 在 NFKC 之後才跑，所以 strip 要寫半形括號", () => {
  assert.equal(
    cleanupChoiceInput("春酒（還剩 3 天）", COUNTDOWN_STRIP),
    "春酒"
  );
  // 寫成全形的 strip 不會生效 —— 這是寫新 strip 時最容易踩的坑
  assert.equal(
    cleanupChoiceInput("春酒（還剩 3 天）", [/（還剩[^）]*）/g]),
    "春酒 還剩 3 天"
  );
});

test("resolveChoice：直接送 value、或送中文顯示名稱，都解析得到", () => {
  const options: Choice[] = [
    { name: "💎 鑽石鎬", value: "diamond_pick" },
    { name: "🪵 木鎬", value: "wood_pick" },
  ];
  assert.equal(resolved("diamond_pick", options).value, "diamond_pick");
  assert.equal(resolved("鑽石鎬", options).value, "diamond_pick");
  assert.equal(resolved("💎 鑽石鎬", options).value, "diamond_pick");
  // 大小寫 / 前後空白不影響
  assert.equal(resolved("  DIAMOND_PICK ", options).value, "diamond_pick");
});

test("resolveChoice：玩家把整行顯示字串貼回欄位也要命中（CLAUDE.md UX #10 的主要情境）", () => {
  const options: Choice[] = [
    { name: "🎉 春酒（還剩 3 天）", value: "6752f0a1b2c3d4e5f6a7b8c9" },
    { name: "🎄 聖誕節（還剩 4 天）", value: "6752f0a1b2c3d4e5f6a7b8ca" },
  ];
  const pastedWholeLine = "🎉 春酒（還剩 3 天）";
  assert.equal(
    resolved(pastedWholeLine, options, { strip: COUNTDOWN_STRIP }).value,
    "6752f0a1b2c3d4e5f6a7b8c9"
  );
  // 只貼名稱（尾巴被 strip 掉）也要指向同一個
  assert.equal(
    resolved("春酒", options, { strip: COUNTDOWN_STRIP }).value,
    "6752f0a1b2c3d4e5f6a7b8c9"
  );
  // 沒給 strip 時，貼整行一樣不能壞
  assert.equal(
    resolved(pastedWholeLine, options).value,
    "6752f0a1b2c3d4e5f6a7b8c9"
  );
});

test("resolveChoice：輸入裡多出來的字要由「解釋得最多」的選項勝出", () => {
  // 來自 choiceInput.ts 註解裡的實際案例：長選項不能被只命中片段的短選項搶走
  const options: Choice[] = [
    { name: "魔晶鎬（升級鑽石鎬）", value: "mythril_pick" },
    { name: "鑽石鎬", value: "diamond_pick" },
  ];
  assert.equal(resolved("魔晶鎬（升級鑽石鎬）", options).value, "mythril_pick");
  assert.equal(resolved("升級鑽石鎬到魔晶鎬", options).value, "mythril_pick");
  assert.equal(resolved("鑽石鎬", options).value, "diamond_pick");
});

test("resolveChoice：解析失敗要回報玩家實際輸入了什麼 + 完整選項", () => {
  const options: Choice[] = [{ name: "💎 鑽石鎬", value: "diamond_pick" }];

  const empty = rejected("   ", options);
  assert.equal(empty.reason, "empty");
  assert.equal(empty.input, "");

  const notFound = rejected("🔥 熔岩鎬", options);
  assert.equal(notFound.reason, "not_found");
  // 錯誤 Container 要能原樣回放玩家輸入（去掉 emoji 後）
  assert.equal(notFound.input, "熔岩鎬");
  assert.deepEqual(notFound.options, options);
});

test("resolveChoice：同分多筆算 ambiguous，但同一個 value 的不同顯示不算", () => {
  const ambiguous = rejected("珍奶", [
    { name: "珍奶", value: "milk_tea_a" },
    { name: "珍奶", value: "milk_tea_b" },
  ]);
  assert.equal(ambiguous.reason, "ambiguous");
  assert.equal(ambiguous.candidates.length, 2);

  // 「珍奶（50嵐）」/「珍奶（清心）」指向同一個 value → 直接取第一個
  assert.equal(
    resolved("珍奶", [
      { name: "珍奶（50嵐）", value: "milk_tea" },
      { name: "珍奶（清心）", value: "milk_tea" },
    ]).value,
    "milk_tea"
  );
});

test("resolveChoice：preferred 可以在同分時挑出唯一一個", () => {
  const options: Choice[] = [
    { name: "珍奶", value: "owned_milk_tea" },
    { name: "珍奶", value: "locked_milk_tea" },
  ];
  assert.equal(
    resolved("珍奶", options, {
      preferred: (o: Choice) => o.value.startsWith("owned_"),
    }).value,
    "owned_milk_tea"
  );
});

test("filterChoices：貼整行時選單不能變 0 筆（雙向比對）", () => {
  const options: Choice[] = [
    { name: "🎉 春酒", value: "spring_party" },
    { name: "🎄 聖誕節", value: "christmas" },
  ];
  // 「選項含輸入」
  assert.equal(filterChoices(options, "春").length, 1);
  // 「輸入含選項」—— 玩家貼了比選項更長的整行
  assert.equal(filterChoices(options, "🎉 春酒（還剩 3 天）").length, 1);
  // 空字串 → 原樣全部回傳
  assert.equal(filterChoices(options, "").length, 2);
  assert.equal(filterChoices(options, "完全不相干").length, 0);
});

test("buildChoices：截到 Discord 上限，且保留呼叫端自己加的欄位", () => {
  const long = "字".repeat(150);
  const built = buildChoices([{ label: long, id: long, keyword: "kw" }], (x) => ({
    name: x.label,
    value: x.id,
    search: x.keyword,
  }));
  assert.equal(built[0].name.length, 100);
  assert.equal(built[0].value.length, 100);
  assert.equal(built[0].search, "kw");
});

test("respondChoices：最多送 25 筆，而且只送 name / value", () => {
  const options = buildChoices(
    Array.from({ length: 40 }, (_, i) => i),
    (i) => ({ name: `選項 ${i}`, value: `v${i}`, search: `s${i}` })
  );
  let sent: { name: string; value: string }[] = [];
  // 測試替身：respondChoices 只會用到 interaction.respond
  const interaction = {
    respond: async (list: { name: string; value: string }[]) => {
      sent = list;
    },
  } as unknown as AutocompleteInteraction;

  return respondChoices(interaction, options, "選項").then(() => {
    assert.equal(sent.length, MAX_OPTIONS);
    assert.deepEqual(Object.keys(sent[0]).sort(), ["name", "value"]);
  });
});
