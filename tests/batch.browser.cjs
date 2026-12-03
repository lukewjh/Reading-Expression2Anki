// Optional browser regression suite. No real provider or Anki requests leave this page.
const { test, before, after } = require('node:test');
const assert = require('node:assert/strict');
const { pathToFileURL } = require('node:url');
const path = require('node:path');
const { chromium } = require(process.env.PLAYWRIGHT_MODULE || 'playwright');
let browser;
before(async () => {
  browser = await chromium.launch({ headless: true, ...(process.env.BROWSER_EXECUTABLE ? { executablePath: process.env.BROWSER_EXECUTABLE } : {}) });
});
after(async () => { await browser?.close(); });
const fields = ['expression', 'expression_type', 'part_of_speech', 'sentence', 'sentence_audio', 'meaning_en', 'meaning_zh', 'ielts_structure', 'grammar_note_en'];
const draft = (content = 'resilient', type = 'vocab') => ({ content, type, sample: `Children can be ${content}.` });
async function fixture(t) {
  const context = await browser.newContext({ viewport: { width: 360, height: 900 } });
  t.after(() => context.close());
  const page = await context.newPage();
  const state = { calls: [], chats: [], tts: [], notes: [], syncError: null, ttsFailures: 0, analysisFailures: 0, delay: 0, mediaFailure: false, missingId: false };
  const errors = [];
  page.on('pageerror', e => errors.push(e.message));
  t.after(() => assert.deepEqual(errors, []));
  await page.addInitScript(() => {
    const stored = { minimaxApiKey: 'test-key', rememberApiKey: true, syncAfterAdd: true };
    const storage = { get: async () => ({ ...stored }), set: async value => Object.assign(stored, value), remove: async key => { delete stored[key]; } };
    window.chrome = {
      storage: { local: storage, session: { get: async () => ({}) }, onChanged: { addListener() {} } },
      runtime: { onMessage: { addListener() {} } },
      tabs: { onActivated: { addListener() {} }, onUpdated: { addListener() {} } }
    };
  });
  await page.route('**/*', async route => {
    const request = route.request();
    if (request.url().startsWith('file:')) return route.continue();
    const body = request.postDataJSON();
    const respond = value => route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify(value), headers: { 'access-control-allow-origin': '*' } });
    if (request.url().includes('/chat/completions')) {
      assert.equal(request.url(), 'https://api.minimaxi.com/v1/chat/completions');
      assert.equal(body.model, 'MiniMax-M2.7');
      const input = JSON.parse(body.messages[1].content);
      assert.deepEqual(Object.keys(input).sort(), ['expression', 'sentence']);
      state.chats.push(input);
      if (state.delay) await new Promise(resolve => setTimeout(resolve, state.delay));
      if (state.analysisFailures-- > 0) return respond({ base_resp: { status_code: 1000, status_msg: 'secret test-key' } });
      return respond({ choices: [{ message: { content: JSON.stringify({ expression_type: 'vocabulary', part_of_speech: 'adjective', meaning_en: `Meaning of ${input.expression}`, meaning_zh: '对应的中文解释', ielts_structure: '', grammar_note_en: 'Used as a complement.' }) } }] });
    }
    if (request.url().includes('/t2a_v2')) {
      state.tts.push(body);
      if (state.ttsFailures-- > 0) return respond({ base_resp: { status_code: 1000, status_msg: 'secret test-key' } });
      return respond({ base_resp: { status_code: 0 }, data: { audio: '494433' } });
    }
    if (request.url() === 'http://127.0.0.1:8765/') {
      state.calls.push(body);
      let result = null;
      let error = null;
      switch (body.action) {
        case 'requestPermission': result = { permission: 'granted' }; break;
        case 'deckNames': result = ['Test deck']; break;
        case 'modelNames': result = ['Reading Expression']; break;
        case 'modelFieldNames': result = fields; break;
        case 'findNotes': result = state.notes.filter(n => body.params.query.includes(`expression:"${n.fields.expression}"`)).map(n => n.id); break;
        case 'notesInfo': result = state.notes.filter(n => body.params.notes.includes(n.id)).map(n => ({ fields: Object.fromEntries(Object.entries(n.fields).map(([k,v]) => [k, { value: v }])) })); break;
        case 'storeMediaFile': if (state.mediaFailure) error = 'media unavailable'; else result = body.params.filename; break;
        case 'addNote': if (!state.missingId) { result = 1000 + state.notes.length; state.notes.push({ ...body.params.note, id: result }); } break;
        case 'sync': error = state.syncError; break;
        default: throw new Error(`Unexpected Anki action ${body.action}`);
      }
      return respond({ result, error });
    }
    throw new Error(`Unexpected network request: ${request.url()}`);
  });
  await page.goto(pathToFileURL(path.resolve(__dirname, '../sidepanel.html')).href);
  await page.waitForFunction(() => document.getElementById('connectionBanner').textContent.includes('Anki 已连接'));
  await page.locator('#batchModeButton').click();
  const parse = async (drafts, audio = false) => {
    if (audio) {
      await page.locator('.batch-defaults summary').click();
      await page.locator('#batchAudioEnabled').check();
    }
    await page.locator('#batchInput').fill(JSON.stringify(drafts));
    await page.locator('#parseBatch').click();
    return page.locator('.batch-row');
  };
  const finished = async row => {
    await row.locator('.batch-actions button').first().waitFor({ state: 'visible' });
    await page.waitForFunction(el => !el.disabled, await row.locator('.batch-actions button').first().elementHandle());
  };
  return { page, state, parse, finished };
}

test('parallel rows have independent timers, voices and results; mode switch preserves drafts', async t => {
  const { page, state, parse, finished } = await fixture(t);
  state.delay = 1200;
  const rows = await parse([draft('resilient'), draft('take for granted', 'chunk')], true);
  await rows.nth(1).locator('.batch-audio select').selectOption('English_Trustworthy_Man');
  await rows.nth(0).getByRole('button', { name: '生成', exact: true }).click();
  await rows.nth(1).getByRole('button', { name: '生成', exact: true }).click();
  assert.equal(await rows.locator('.race-timer:visible').count(), 2);
  assert.equal(await rows.locator('.batch-actions button:first-child:disabled').count(), 2);
  if (process.env.BATCH_SCREENSHOT_DIR) await page.screenshot({ path: path.join(process.env.BATCH_SCREENSHOT_DIR, 'batch-running.png'), fullPage: true });
  await finished(rows.nth(0)); await finished(rows.nth(1));
  assert.equal(state.chats.length, 2);
  assert.deepEqual(state.tts.map(x => x.voice_setting.voice_id), ['English_Graceful_Lady', 'English_Trustworthy_Man']);
  assert.equal(await rows.locator('.batch-editor:visible').count(), 0);
  await rows.nth(1).getByRole('button', { name: '✓ 检查', exact: true }).click();
  assert.equal(await page.locator('#batch-2-expression_type').inputValue(), 'chunk');
  assert.equal(await page.locator('#batch-2-meaning_en').inputValue(), 'Meaning of take for granted');
  assert.equal(await page.evaluate(() => document.documentElement.scrollWidth > innerWidth), false);
  if (process.env.BATCH_SCREENSHOT_DIR) await page.screenshot({ path: path.join(process.env.BATCH_SCREENSHOT_DIR, 'batch-review.png'), fullPage: true });
  await page.locator('#singleModeButton').click();
  await page.locator('#batchModeButton').click();
  assert.equal(await rows.count(), 2);
  assert.equal(state.calls.filter(x => ['storeMediaFile', 'addNote', 'sync'].includes(x.action)).length, 0);
});

test('audio failure preserves edited text; retry sends no second analysis and source/voice changes invalidate audio', async t => {
  const { page, state, parse, finished } = await fixture(t);
  state.ttsFailures = 1;
  const row = (await parse([draft()], true)).first();
  await row.getByRole('button', { name: '生成', exact: true }).click(); await finished(row);
  assert.match(await row.locator('.batch-status').textContent(), /文本已保留/);
  assert.doesNotMatch(await row.textContent(), /test-key/);
  assert.equal(await row.getByRole('button', { name: '导入 Anki' }).isDisabled(), true);
  await row.getByRole('button', { name: '✓ 检查' }).click();
  await page.locator('#batch-1-meaning_en').fill('My edited definition');
  await row.getByRole('button', { name: '重试音频' }).click(); await finished(row);
  assert.equal(state.chats.length, 1);
  assert.equal(await page.locator('#batch-1-meaning_en').inputValue(), 'My edited definition');
  await row.locator('.batch-audio select').selectOption('English_Trustworthy_Man');
  assert.equal(await row.getByRole('button', { name: '导入 Anki' }).isDisabled(), true);
  await row.locator('.batch-audio input').uncheck();
  assert.equal(await row.getByRole('button', { name: '导入 Anki' }).isEnabled(), true);
  await page.locator('#batch-1-sentence').fill('A different sentence.');
  assert.equal(await row.getByRole('button', { name: '导入 Anki' }).isDisabled(), true);
});

test('duplicate checks are serialized; confirmation writes once; sync retry never adds again', async t => {
  const { page, state, parse, finished } = await fixture(t);
  state.syncError = 'Sync status 3 not one of [0, 1]';
  const rows = await parse([draft(), draft()], true);
  for (let i=0;i<2;i++) { await rows.nth(i).getByRole('button', { name: '生成', exact: true }).click(); await finished(rows.nth(i)); }
  await rows.nth(0).getByRole('button', { name: '导入 Anki' }).click();
  await rows.nth(1).getByRole('button', { name: '导入 Anki' }).click();
  await finished(rows.nth(1));
  assert.equal(state.notes.length, 1);
  assert.match(await rows.nth(0).locator('.batch-status').textContent(), /完整同步/);
  assert.equal(await rows.nth(0).getByRole('button', { name: '已导入', exact: true }).isDisabled(), true);
  assert.equal(await rows.nth(1).getByRole('button', { name: '仍然添加', exact: true }).isVisible(), true);
  await rows.nth(1).getByRole('button', { name: '仍然添加', exact: true }).click();
  await page.waitForFunction(() => document.querySelectorAll('.batch-actions .primary-button')[1].textContent === '已导入');
  assert.equal(state.notes.length, 2);
  assert.equal(state.notes[1].options.allowDuplicate, true);
  assert.match(state.notes[0].fields.sentence_audio, /^\[sound:reading_sentence_[a-f0-9]{24}\.mp3\]$/);
  assert.equal(state.notes[0].fields.sentence_audio, state.notes[1].fields.sentence_audio);
  assert.deepEqual(state.calls.filter(x => ['storeMediaFile', 'addNote', 'sync'].includes(x.action)).map(x => x.action), ['storeMediaFile', 'addNote', 'sync', 'storeMediaFile', 'addNote', 'sync']);
  state.syncError = null;
  await rows.nth(0).getByRole('button', { name: '我已在 Anki 完整同步，再试一次' }).click();
  await page.waitForFunction(() => document.querySelector('.batch-status').textContent.includes('已导入并同步'));
  assert.equal(state.notes.length, 2);
});

test('media failure stops add; explicit audio opt-out permits a text-only import', async t => {
  const { page, state, parse, finished } = await fixture(t);
  state.mediaFailure = true;
  const row = (await parse([draft()], true)).first();
  await row.getByRole('button', { name: '生成', exact: true }).click(); await finished(row);
  await row.getByRole('button', { name: '导入 Anki' }).click(); await finished(row);
  assert.equal(state.notes.length, 0);
  assert.match(await row.locator('.batch-status').textContent(), /media unavailable/);
  await row.locator('.batch-audio input').uncheck();
  await row.getByRole('button', { name: '导入 Anki' }).click();
  await page.waitForFunction(() => document.querySelector('.batch-actions .primary-button').textContent === '已导入');
  assert.equal(state.notes[0].fields.sentence_audio, '');
});

test('analysis failure is row-local and duplicate approval is invalidated by edits', async t => {
  const { page, state, parse, finished } = await fixture(t);
  const rows = await parse([draft('resilient'), draft('patient')]);
  state.analysisFailures = 1;
  await rows.nth(0).getByRole('button', { name: '生成', exact: true }).click(); await finished(rows.nth(0));
  await rows.nth(1).getByRole('button', { name: '生成', exact: true }).click(); await finished(rows.nth(1));
  assert.equal(await rows.nth(0).getByRole('button', { name: '导入 Anki' }).isDisabled(), true);
  assert.equal(await rows.nth(1).getByRole('button', { name: '导入 Anki' }).isEnabled(), true);
  state.notes.push({ id: 12, fields: { expression: 'patient', sentence: '<img src=x onerror=alert(1)>', meaning_en: 'An existing definition.' } });
  await rows.nth(1).getByRole('button', { name: '导入 Anki' }).click(); await finished(rows.nth(1));
  assert.equal(await rows.nth(1).locator('.batch-duplicates img').count(), 0);
  assert.match(await rows.nth(1).locator('.batch-duplicates').textContent(), /<img/);
  await rows.nth(1).getByRole('button', { name: '✓ 检查' }).click();
  await page.locator('#batch-2-meaning_en').fill('Edited');
  assert.equal(await rows.nth(1).locator('.batch-duplicates').isVisible(), false);
});

test('ordinary mode still generates text and audio through shared requests', async t => {
  const { page, state } = await fixture(t);
  await page.locator('#singleModeButton').click();
  await page.locator('#expression').fill('resilient');
  await page.locator('#sentence').fill('Children can be resilient.');
  await page.locator('#analyzeContext').click();
  await page.locator('#analysisResults').waitFor({ state: 'visible' });
  assert.equal(await page.locator('#meaningEn').inputValue(), 'Meaning of resilient');
  await page.locator('#audioEnabled').check();
  await page.locator('#generateAudioPreview').click();
  await page.locator('#audioPreview').waitFor({ state: 'visible' });
  assert.equal(state.tts.length, 1);
  assert.equal(state.notes.length, 0);
});

test('missing note ID never reports success or starts sync', async t => {
  const { state, parse, finished } = await fixture(t);
  state.missingId = true;
  const row = (await parse([draft()])).first();
  await row.getByRole('button', { name: '生成', exact: true }).click(); await finished(row);
  await row.getByRole('button', { name: '导入 Anki' }).click(); await finished(row);
  assert.match(await row.locator('.batch-status').textContent(), /没有返回新笔记 ID/);
  assert.equal(state.calls.filter(x => x.action === 'sync').length, 0);
  assert.equal(await row.getByRole('button', { name: '导入 Anki' }).isEnabled(), true);
});
