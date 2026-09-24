const test = require("node:test");
const assert = require("node:assert/strict");

const {
  normalizeExpression,
  inferExpressionType,
  parseMiniMaxContextAnalysisResponse,
  escapeAnkiSearchValue,
  hexToBytes,
  bytesToBase64,
  describeAnkiSyncError
} = require("../utils.js");

test("normalizeExpression ignores case and repeated whitespace", () => {
  assert.equal(normalizeExpression("  Account   For "), "account for");
});

test("inferExpressionType separates words and chunks", () => {
  assert.equal(inferExpressionType("elaborate"), "vocabulary");
  assert.equal(inferExpressionType("account for"), "chunk");
});

test("escapeAnkiSearchValue escapes slash and quote characters", () => {
  assert.equal(escapeAnkiSearchValue('say "hello" \\ now'), 'say \\"hello\\" \\\\ now');
});

test("MiniMax contextual analysis parses fenced JSON after reasoning", () => {
  const content = `<think>Analyze the context.</think>\n\`\`\`json
    {"expression_type":"chunk","part_of_speech":"phrasal verb","meaning_en":"To make up a proportion.","meaning_zh":"占据一定比例。","ielts_structure":"A accounts for X% of B","grammar_note_en":"The subject is the measured category."}
  \`\`\``;

  assert.deepEqual(parseMiniMaxContextAnalysisResponse(content), {
    expression_type: "chunk",
    part_of_speech: "phrasal verb",
    meaning_en: "To make up a proportion.",
    meaning_zh: "占据一定比例。",
    ielts_structure: "A accounts for X% of B",
    grammar_note_en: "The subject is the measured category."
  });
});

test("MiniMax contextual analysis rejects missing required fields", () => {
  assert.throws(
    () => parseMiniMaxContextAnalysisResponse('{"expression_type":"vocabulary"}'),
    /遗漏了字段 part_of_speech/
  );
});

test("MiniMax hex audio converts to the base64 format AnkiConnect expects", () => {
  const bytes = hexToBytes("494433");
  assert.deepEqual([...bytes], [0x49, 0x44, 0x33]);
  assert.equal(bytesToBase64(bytes), "SUQz");
});

test("invalid MiniMax audio hex is rejected", () => {
  assert.throws(() => hexToBytes("xyz"), /有效的 MP3 数据/);
  assert.throws(() => hexToBytes("abc"), /有效的 MP3 数据/);
});

test("Anki full-sync status is translated into actionable guidance", () => {
  const result = describeAnkiSyncError(
    new Error("Sync status 2 not one of [0, 1] - see SyncCollectionResponse.ChangesRequired")
  );

  assert.equal(result.requiresFullSync, true);
  assert.match(result.message, /电脑端 Anki 点击同步/);
  assert.match(result.message, /保留电脑端还是 AnkiWeb 端/);
});

test("ordinary Anki sync errors retain their useful details", () => {
  const result = describeAnkiSyncError(new Error("network unavailable"));

  assert.equal(result.requiresFullSync, false);
  assert.match(result.message, /network unavailable/);
});

const { parseBatchInput } = require('../utils.js');
test('batch JSON maps vocab and preserves explicit chunk classification', () => {
  assert.deepEqual(parseBatchInput(JSON.stringify([
    { content: ' resilient ', type: 'vocab', sample: 'Children are resilient.' },
    { content: 'The more ..., the more ...', type: 'chunk', sample: 'The more you read, the more you learn.' }
  ])), [
    { expression: 'resilient', expression_type: 'vocabulary', sentence: 'Children are resilient.' },
    { expression: 'The more ..., the more ...', expression_type: 'chunk', sentence: 'The more you read, the more you learn.' }
  ]);
});
test('batch JSON rejects malformed and empty input', () => {
  for (const input of ['', '[{content: "x"}]', '{}', '[]', 'null']) assert.throws(() => parseBatchInput(input));
});
test('batch JSON reports the exact invalid row and field without accepting a partial batch', () => {
  const valid = { content: 'x', type: 'vocab', sample: 'X.' };
  for (const invalid of [null, { ...valid, sample: ' ' }, { ...valid, sample: 42 }]) {
    assert.throws(() => parseBatchInput(JSON.stringify([valid, invalid])), /第 2 项/);
  }
  assert.throws(() => parseBatchInput(JSON.stringify([{ ...valid, type: 'sentence' }])), /type/);
});
