// 派發表的覆蓋率檢查：「有沒有哪一顆按鈕沒人接」。
//
// 做法是把 src/ 底下每一處 setCustomId(...) 靜態求值出固定前綴，再逐一丟給
// 真正的派發表，確認至少有一支 handler 會被叫到。漏標 customIdPrefixes 的下場
// 就是玩家按了沒反應，而 tsc 與其他測試都抓不到 —— 這支測試就是守這件事。
//
// 反方向（宣告了卻沒有對應按鈕的舊前綴）刻意不檢查：多宣告一個沒人產出的前綴，
// 最多只是讓那支 handler 多進一次候選清單，沒有實際影響；而且很多 customId 是
// 由 helper 函式組出來再傳進 setCustomId，靜態掃不到，硬檢查只會一堆假警報。

import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import type * as TS from "typescript";

import { InteractionRouter, type InteractionHandler } from "./interactionRouter";
import getAllFiles = require("../utils/getAllFiles");
import loadModule = require("../utils/loadModule");

const SRC = path.resolve(__dirname, "..", "..", "src");

/**
 * 不是派發用的 customId，所以「沒有 handler 接」是正確的。三類：
 *   1. Modal 的輸入欄位 id（TextInputBuilder.setCustomId），只會被
 *      fields.getTextInputValue() 讀，不會進 interactionCreate。
 *   2. 分頁按鈕的 action 字串（例：shop_nav_<cat>_<page>_<action> 的 action）。
 *   3. 由指令自己開 collector / awaitMessageComponent 接走的元件
 *      （/help、/樂透 紀錄、/推薦、/股市 報價、/吃什麼 清單）。
 */
const NOT_DISPATCHED = new Set([
  // 1. Modal 輸入欄位
  "amount", "bid_amount", "bulk_qty", "buyout", "cardno_text", "coal", "count",
  "hex_color", "note", "number_value", "price", "prize_", "qty", "reason", "reward", "shares", "title_text",
  // 2. 分頁 action
  "first", "last", "next", "prev",
  // 3. collector 自己接
  "help_category", "help_command", "help_home",
  "lh_filter_result", "lh_filter_type", "lh_next", "lh_page", "lh_prev",
  "page_info",
  "rec_first", "rec_last", "rec_next", "rec_page", "rec_prev",
  "stkq_buy", "stkq_chart_1d", "stkq_chart_1m", "stkq_chart_1w", "stkq_modal_",
  "stkq_pick", "stkq_refresh", "stkq_sell",
]);

function walkFiles(dir: string, out: string[] = []): string[] {
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const p = path.join(dir, entry.name);
    if (entry.isDirectory()) walkFiles(p, out);
    else if (entry.name.endsWith(".ts") && !entry.name.endsWith(".d.ts")) out.push(p);
  }
  return out;
}

/** 掃出所有 setCustomId(...) / custom_id: ... 能靜態求值的固定前綴。 */
function collectCustomIdPrefixes(ts: typeof TS): Set<string> {
  const sources = walkFiles(SRC).map((file) =>
    ts.createSourceFile(file, fs.readFileSync(file, "utf8"), ts.ScriptTarget.Latest, true),
  );

  // 第一輪：SCREAMING_CASE 的字串常數（前綴幾乎都長這樣），名稱不分模組直接查。
  const consts = new Map<string, Set<string>>();
  const literalOf = (node: TS.Node | undefined): string | null => {
    if (!node) return null;
    if (ts.isStringLiteral(node) || ts.isNoSubstitutionTemplateLiteral(node)) return node.text;
    if (ts.isAsExpression(node) || ts.isParenthesizedExpression(node)) return literalOf(node.expression);
    return null;
  };
  for (const sf of sources) {
    const visit = (node: TS.Node) => {
      const named =
        (ts.isVariableDeclaration(node) && ts.isIdentifier(node.name) && node.name.text) ||
        (ts.isPropertyAssignment(node) &&
          (ts.isIdentifier(node.name) || ts.isStringLiteral(node.name)) &&
          node.name.text);
      if (named && /^[A-Z][A-Z0-9_]*$/.test(named)) {
        const lit = literalOf(
          ts.isVariableDeclaration(node) ? node.initializer : (node as TS.PropertyAssignment).initializer,
        );
        if (lit !== null) {
          const bucket = consts.get(named) ?? new Set<string>();
          bucket.add(lit);
          consts.set(named, bucket);
        }
      }
      ts.forEachChild(node, visit);
    };
    visit(sf);
  }

  const resolveFull = (node: TS.Expression): Set<string> | null => {
    if (ts.isAsExpression(node) || ts.isParenthesizedExpression(node)) return resolveFull(node.expression);
    if (ts.isStringLiteral(node) || ts.isNoSubstitutionTemplateLiteral(node)) return new Set([node.text]);
    const name = ts.isIdentifier(node)
      ? node.text
      : ts.isPropertyAccessExpression(node) && ts.isIdentifier(node.name)
        ? node.name.text
        : null;
    return name ? (consts.get(name) ?? null) : null;
  };

  /** 求值到第一個無法靜態決定的片段為止（截斷 = 前綴比實際短，不影響覆蓋率判斷）。 */
  const staticPrefixes = (node: TS.Expression): Set<string> => {
    if (ts.isAsExpression(node) || ts.isParenthesizedExpression(node)) return staticPrefixes(node.expression);
    if (ts.isStringLiteral(node) || ts.isNoSubstitutionTemplateLiteral(node)) return new Set([node.text]);
    if (ts.isTemplateExpression(node)) {
      let acc = new Set([node.head.text]);
      for (const span of node.templateSpans) {
        const vals = resolveFull(span.expression);
        if (!vals) return acc;
        const next = new Set<string>();
        for (const a of acc) for (const v of vals) next.add(a + v + span.literal.text);
        acc = next;
        if (acc.size > 64) return acc;
      }
      return acc;
    }
    if (ts.isBinaryExpression(node) && node.operatorToken.kind === ts.SyntaxKind.PlusToken) {
      const left = staticPrefixes(node.left);
      const right = resolveFull(node.right);
      if (!right) return left;
      const out = new Set<string>();
      for (const a of left) for (const b of right) out.add(a + b);
      return out;
    }
    return resolveFull(node) ?? new Set([""]);
  };

  const out = new Set<string>();
  for (const sf of sources) {
    const visit = (node: TS.Node) => {
      if (
        ts.isCallExpression(node) &&
        ts.isPropertyAccessExpression(node.expression) &&
        node.expression.name.text === "setCustomId" &&
        node.arguments.length
      ) {
        for (const p of staticPrefixes(node.arguments[0])) if (p) out.add(p);
      }
      if (
        ts.isPropertyAssignment(node) &&
        (ts.isIdentifier(node.name) || ts.isStringLiteral(node.name)) &&
        node.name.text === "custom_id"
      ) {
        for (const p of staticPrefixes(node.initializer)) if (p) out.add(p);
      }
      ts.forEachChild(node, visit);
    };
    visit(sf);
  }
  return out;
}

function buildRealRouter() {
  const dir = path.join(__dirname, "..", "events", "interactionCreate");
  const entries = getAllFiles(dir)
    .sort()
    .map((file) => ({ file: path.basename(file), fn: loadModule(file) as InteractionHandler }));
  return { entries, router: new InteractionRouter(entries) };
}

// typescript 是 devDependency；正式環境把它裁掉時這支測試略過即可。
let ts: typeof TS | null = null;
try {
  ts = require("typescript") as typeof TS;
} catch {
  ts = null;
}

test("每支 handler 都匯出函式，而且都宣告了 customIdPrefixes", () => {
  const { entries, router } = buildRealRouter();
  const notFunction = entries.filter((e) => typeof e.fn !== "function").map((e) => e.file);
  assert.deepEqual(notFunction, [], "這些檔案沒有匯出函式，eventHandler 會整個跳過");

  // always（沒宣告前綴）是允許的退路，但新增 handler 時應該要標；
  // 這裡只是把現況鎖住，真的需要全跑的話把檔名寫進這個清單。
  assert.equal(router.stats.always, 0, "有 handler 沒宣告 customIdPrefixes");
  assert.equal(router.stats.total, entries.length);
});

test("每一個會被產出的 customId 都至少有一支 handler 接", { skip: !ts }, () => {
  const { router } = buildRealRouter();
  const unmatched = [...collectCustomIdPrefixes(ts as typeof TS)]
    .filter((id) => !NOT_DISPATCHED.has(id))
    .filter((id) => router.matchedFiles(id).length === 0)
    .sort();
  assert.deepEqual(
    unmatched,
    [],
    "這些 customId 沒有任何 handler 會被叫到（漏標 customIdPrefixes，或它根本不該派發 → 加進 NOT_DISPATCHED）",
  );
});
