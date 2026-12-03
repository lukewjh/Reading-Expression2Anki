const { test } = require("node:test");
const assert = require("node:assert/strict");
const {
  articleIssue, splitArticle, parsePractice, parsePracticePlan, parsePracticeGroup,
  gradeAnswer, answerFitsLimit, paragraphLabel
} = require("../ielts-core.js");
const { paragraphs, fixturePractice, fixtureShortPractice } = require("./ielts-fixture.cjs");

const parse = value => parsePractice(JSON.stringify(value), paragraphs, 12);

test("preserves article text and rejects an excerpt outside the supported size", () => {
  assert.deepEqual(splitArticle(" A  paragraph.\r\nContinued.\r\n\r\nAnother ’quote’. "), ["A paragraph. Continued.", "Another ’quote’."]);
  assert.equal(articleIssue(paragraphs), "");
  assert.match(articleIssue(["too short"]), /至少 150/);
  const longPassage = Array.from({ length: 300 }, (_, index) => "word ".repeat(index < 100 ? 34 : 33).trim());
  assert.equal(articleIssue(longPassage), "");
  assert.match(articleIssue(["word ".repeat(10_001).trim()]), /10001 词，最多 10000 词/);
  assert.match(articleIssue(Array(301).fill("A paragraph.")), /301 段，最多 300 段/);
  assert.match(articleIssue(["longwordabcdefghij ".repeat(5500).trim()]), /最多 100000 个字符/);
  assert.equal(paragraphLabel(26), "AA");
  assert.equal(paragraphLabel(299), "KN");
});

test("validates grouped questions and allows Not Given without a quote", () => {
  const groups = parsePractice("<think>reasoning</think>\n" + JSON.stringify(fixturePractice()), paragraphs, 12);
  assert.deepEqual(groups.map(group => group.type), ["facts", "headings", "sentence"]);
  assert.deepEqual(groups[0].items[2].evidence, []);
  assert.equal(groups[1].options[2].id, "iii");
  assert.equal(groups[2].items[3].id, 12);
});

test("a plan must use distinct supported types and add up to the requested question count", () => {
  const blueprint = { groups: [{ type: "facts", count: 4 }, { type: "sentence", count: 4 }] };
  const read = () => parsePracticePlan(JSON.stringify(blueprint), paragraphs, 8);
  assert.deepEqual(read(), blueprint.groups);
  blueprint.groups[1].count = 3;
  assert.throws(read, /题量合计需为 8/);
  blueprint.groups[1] = { type: "facts", count: 4 };
  assert.throws(read, /重复的题型/);
  blueprint.groups = [{ type: "headings", count: 6 }, { type: "facts", count: 2 }];
  assert.throws(read, /超过原文段落数/);
});

test("an individual group uses the planned type and count and rejects a repeated stem", () => {
  const [group] = fixturePractice().groups;
  delete group.type;
  const plan = { type: "facts", count: 4 };
  const read = (previous = []) => parsePracticeGroup(JSON.stringify(group), paragraphs, plan, previous);
  assert.equal(read().type, "facts");
  assert.throws(() => read([group.items[0].prompt.toUpperCase()]), /题干缺失、过长或重复/);
  group.items.pop();
  assert.throws(() => read(), /本组需要 4 题/);
});

test("rejects invented evidence, partial words, and evidence in the wrong paragraph", () => {
  const generated = fixturePractice();
  generated.groups[0].items[0].evidence[0].paragraph = 2;
  assert.throws(() => parse(generated), /引用无法/);

  const incomplete = fixturePractice();
  incomplete.groups[2].items[0].answers = ["tim"];
  assert.throws(() => parse(incomplete), /不是引用中的原词/);
});

test("derives matching answers from verified quotes when model labels disagree", () => {
  const mismatch = fixtureShortPractice();
  const item = mismatch.groups[1].items[0];
  const { matchQuote } = item;
  delete item.matchQuote;
  item.answers = ["A"];
  item.evidence = [{ paragraph: 3, quote: matchQuote }];
  item.explanation = "A 段给出筛选条件。";

  const [matching] = parsePractice(JSON.stringify(mismatch), paragraphs, 8).filter(group => group.type === "information");
  assert.deepEqual(matching.items[0].answers, ["B"]);
  assert.deepEqual(matching.items[0].evidence, [{ paragraph: 2, quote: matchQuote }]);
  assert.match(matching.items[0].explanation, /B 段/);
});

test("rejects matching evidence when it is missing from the passage or spans different paragraphs", () => {
  const missing = fixtureShortPractice();
  missing.groups[1].items[0].matchQuote = "They stopped collecting all observations.";
  assert.throws(() => parsePractice(JSON.stringify(missing), paragraphs, 8), /引文无法在正文中找到/);

  const split = fixtureShortPractice();
  const item = split.groups[1].items[0];
  const { matchQuote } = item;
  delete item.matchQuote;
  item.evidence = [{ quote: matchQuote }, { quote: "a third tank, but this was never installed" }];
  assert.throws(() => parsePractice(JSON.stringify(split), paragraphs, 8), /定位引文分散/);
});

test("rejects a matching quote that appears in more than one paragraph", () => {
  const input = fixtureShortPractice();
  const passage = [...paragraphs];
  passage[0] += ` They ${input.groups[1].items[0].matchQuote}.`;
  assert.throws(() => parsePractice(JSON.stringify(input), passage, 8), /无法确定唯一答案/);
});

test("accepts different multiple-choice counts without a group count or with a stale count", () => {
  const practice = fixtureShortPractice();
  for (const choose of [undefined, 2, "3"]) {
    practice.groups[0].choose = choose;
    const [multiple] = parsePractice(JSON.stringify(practice), paragraphs, 8);
    assert.deepEqual(multiple.items.map(item => item.answers.length), [2, 3]);
  }
});

test("rejects multiple-choice answers that have the wrong count or are outside the options", () => {
  for (const answers of [["A"], ["A", "B", "C", "D"], ["A", "Z"]]) {
    const practice = fixtureShortPractice();
    practice.groups[0].items[0].answers = answers;
    assert.throws(() => parsePractice(JSON.stringify(practice), paragraphs, 8), /2 或 3 个有效/);
  }
});

test("checks single, multiple, matching, and text answers using local rules", () => {
  const groups = parsePractice(JSON.stringify(fixtureShortPractice()), paragraphs, 8);
  assert.equal(gradeAnswer(groups[0], groups[0].items[0], ["C", "A"]), true);
  assert.equal(gradeAnswer(groups[0], groups[0].items[0], ["C"]), false);
  assert.equal(gradeAnswer(groups[1], groups[1].items[0], "B"), true);
  assert.equal(gradeAnswer(groups[2], groups[2].items[0], "  UNTREATED  timber "), true);
  assert.equal(gradeAnswer(groups[2], groups[2].items[0], "the untreated timber"), false);
  assert.equal(answerFitsLimit("twice-weekly 2018", { wordLimit: 1, allowNumber: true }), true);
  assert.equal(answerFitsLimit("2024", { wordLimit: 2, allowNumber: false }), false);
});
