import { test } from "node:test";
import assert from "node:assert/strict";
import { festival } from "../../config";
import * as clock from "./clock";
import * as rules from "./lanternRules";

const cfg = festival.lantern;
const at = (iso: string) => clock.parseLocal(iso);

const lantern = (answerers: number, solvers: number, over: Partial<rules.ScoredLantern> = {}): rules.ScoredLantern => ({
  authorId: "author",
  guesses: Object.fromEntries(Array.from({ length: answerers }, (_, i) => [`u${i}`, 1])),
  solvedBy: Array.from({ length: solvers }, (_, i) => `u${i}`),
  status: "closed",
  ...over,
});

test("答案比對不計較全形、簡繁、大小寫、空白與標點", () => {
  assert.ok(rules.isCorrect("「西瓜」！", ["西瓜"]));
  assert.ok(rules.isCorrect("ＡＢＣ", ["abc"]));
  assert.ok(rules.isCorrect("苹果", ["蘋果"]));
  assert.ok(!rules.isCorrect("", ["西瓜"]));
  assert.ok(!rules.isCorrect("！", ["？"]));
  assert.ok(!rules.isCorrect("西", ["西瓜"]));
});

test("多個答案拆得開，去掉空的和重複的", () => {
  assert.deepEqual(rules.parseAnswers("花生、土豆，花生、 、！"), ["花生", "土豆"]);
});

test("系統題都有答案，而且題目沒有寫出答案", () => {
  for (const { question, answers } of cfg.systemRiddles) {
    assert.ok(answers.length > 0);
    assert.ok(question.length <= cfg.maxQuestionLength);
    for (const a of answers) assert.ok(!question.includes(a), `${question} 寫出了 ${a}`);
  }
});

test("掛燈謎的期限、公布時間與情人節加掛", () => {
  assert.ok(!rules.canHang(at("2027-02-12T23:59:00")));
  assert.ok(rules.canHang(at("2027-02-19T23:59:00")));
  assert.ok(!rules.canHang(at("2027-02-20T00:00:00")));
  assert.equal(rules.closesAt(at("2027-02-15T12:00:00")), at("2027-02-16T12:00:00"));
  assert.equal(rules.closesAt(at("2027-02-19T23:59:00")), at(cfg.endAt));
  assert.equal(rules.hangLimit(at("2027-02-14T12:00:00")), 3);
  assert.equal(rules.hangLimit(at("2027-02-15T00:00:00")), 2);
});

test("猜中的人平分，單人最多拿三分之一", () => {
  assert.equal(rules.solverShare(lantern(5, 0)), 0);
  assert.equal(rules.solverShare(lantern(5, 1)), 33);
  assert.equal(rules.solverShare(lantern(5, 2)), 33);
  assert.equal(rules.solverShare(lantern(10, 5)), 20);
});

test("出題分：滿 5 人作答才有，一半猜中最高，全中全不中是 0", () => {
  assert.equal(rules.authorScore(lantern(4, 2)), 0);
  assert.equal(rules.authorScore(lantern(10, 5)), cfg.authorMax);
  assert.equal(rules.authorScore(lantern(10, 10)), 0);
  assert.equal(rules.authorScore(lantern(10, 0)), 0);
  assert.equal(rules.authorScore(lantern(10, 5, { authorId: null })), 0);
});

test("排行只算已公布的燈謎，出題分有上限", () => {
  const ranks = rules.rank([
    lantern(10, 5),
    lantern(10, 5),
    lantern(10, 5),
    lantern(10, 5, { status: "open" }),
    lantern(10, 5, { status: "removed" }),
  ]);
  const author = ranks.find((r) => r.userId === "author");
  assert.equal(author?.total, cfg.authorCap);
  assert.equal(ranks.find((r) => r.userId === "u0")?.total, 60);
});

test("題目擋得住網址和邀請連結，不會誤擋一般文字", () => {
  for (const s of ["來 https://a.b/c", "discord.gg/abc", "ｄｉｓｃｏｒｄ．ｇｇ/abc", "www.x", "看 shop.example.com 吧"]) {
    assert.ok(rules.hasLink(s), s);
  }
  for (const s of ["3.14 是什麼（猜一字）", "A:B=1/2...", "一口咬掉牛尾巴（猜一字）"]) assert.ok(!rules.hasLink(s), s);
});

test("斜線不會把一個答案拆成兩個", () => {
  assert.deepEqual(rules.parseAnswers("1/2"), ["1/2"]);
});

test("同分同名次", () => {
  const ranks = [30, 20, 20, 10].map((total, i) => ({ userId: `u${i}`, total, solved: 0 }));
  assert.deepEqual(ranks.map((r) => rules.placeOf(ranks, r.total)), [1, 2, 2, 4]);
});
