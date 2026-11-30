const { test, before, after } = require("node:test");
const assert = require("node:assert/strict");
const path = require("node:path");
const { pathToFileURL } = require("node:url");
const { chromium } = require(process.env.PLAYWRIGHT_MODULE || "playwright");
const { paragraphs, fixturePractice, fixtureShortPractice } = require("./ielts-fixture.cjs");
const { parsePractice } = require("../ielts-core.js");

const title = "A railway turned into a garden";
const fileUrl = name => pathToFileURL(path.resolve(__dirname, "..", name)).href;
const articleUrl = "https://reading.example/garden";
let browser;
before(async () => {
  browser = await chromium.launch({ headless: true, ...(process.env.BROWSER_EXECUTABLE ? { executablePath: process.env.BROWSER_EXECUTABLE } : {}) });
});
after(async () => { await browser?.close(); });

async function fixture(t) {
  const context = await browser.newContext({ viewport: { width: 360, height: 880 } });
  const errors = [];
  context.on("page", page => page.on("pageerror", error => errors.push(error.message)));
  t.after(async () => {
    await context.close();
    assert.deepEqual(errors, []);
  });
  const state = {
    chats: [], models: [], chatFailures: [], anki: [],
    session: new Map(), denyExtraction: false, invalidQuote: false, invalidGroup: null
  };
  await context.route("**/*", async route => {
    const request = route.request();
    if (request.url().startsWith("file:")) return route.continue();
    if (request.url() === articleUrl) {
      return route.fulfill({
        contentType: "text/html",
        body: `<!doctype html><title>Garden · Reading example</title>
          <nav><p>Ignore navigation links and related articles.</p></nav>
          <main><article><h1>${title}</h1>${paragraphs.map(text => `<p>${text}</p>`).join("")}
          <p hidden>Hidden tracking text.</p><aside><p>Subscribe to our newsletter.</p></aside>
          </article></main>`
      });
    }
    const body = request.postDataJSON();
    const respond = (value, status = 200) => route.fulfill({
      status, contentType: "application/json", body: JSON.stringify(value),
      headers: { "access-control-allow-origin": "*" }
    });
    if (request.url().endsWith("/chat/completions")) {
      assert.equal(request.url(), "https://api.minimax.cn/v1/chat/completions");
      const input = JSON.parse(body.messages[1].content);
      state.chats.push(input);
      state.models.push(body.model);
      const failure = state.chatFailures.shift();
      if (failure) return respond(failure.payload, failure.status);
      if (input.type) {
        const group = [...fixturePractice().groups, ...fixtureShortPractice().groups].find(group => group.type === input.type);
        if (state.invalidGroup === input.type) group.items[0].evidence[0].quote = "A fake quotation";
        delete group.type;
        return respond({ choices: [{ message: { content: JSON.stringify(group) } }] });
      }
      const output = input.questionCount === 8 ? fixtureShortPractice() : fixturePractice();
      if (body.messages[0].content.startsWith("Plan IELTS")) {
        const groups = output.groups.map(group => ({ type: group.type, count: group.items.length }));
        return respond({ choices: [{ message: { content: JSON.stringify({ groups }) } }] });
      }
      if (state.invalidQuote) output.groups[0].items[0].evidence[0].quote = "An invented quotation";
      return respond({ choices: [{ message: { content: JSON.stringify(output) } }] });
    }
    if (request.url() === "http://127.0.0.1:8765/") {
      state.anki.push(body.action);
      return respond({ error: "Anki is offline in this fixture.", result: null });
    }
    throw new Error(`Unexpected request ${request.url()}`);
  });
  const articlePage = await context.newPage();
  await articlePage.goto(articleUrl);
  await context.exposeBinding("simulateExtract", async (_, tabId, source) => {
    assert.equal(tabId, 42);
    if (state.denyExtraction) throw new Error("No access to this tab");
    return articlePage.evaluate(source);
  });
  await context.exposeBinding("readSession", (_, key) => ({ [key]: state.session.get(key) }));
  await context.exposeBinding("writeSession", (_, values) => {
    for (const [key, value] of Object.entries(values)) state.session.set(key, value);
  });
  await context.exposeBinding("removeSession", (_, key) => { state.session.delete(key); });
  await context.exposeBinding("openPracticeTab", async (_, url) => {
    const page = await context.newPage();
    await page.goto(url);
  });
  await context.addInitScript(() => {
    window.chrome = {
      storage: {
        local: { get: async () => ({}), set: async () => {}, remove: async () => {} },
        session: { get: window.readSession, set: window.writeSession, remove: window.removeSession },
        onChanged: { addListener() {} }
      },
      runtime: { onMessage: { addListener() {} }, getURL: name => new URL(name, location.href).href },
      tabs: { query: async () => [{ id: 42 }], create: ({ url }) => window.openPracticeTab(url) },
      scripting: {
        executeScript: async ({ target, func }) => [{ result: await window.simulateExtract(target.tabId, "(" + func + ")()") }]
      }
    };
  });
  return { context, state };
}

test("IELTS entry extracts just the passage and continues through local review with Anki offline", async t => {
  const { context, state } = await fixture(t);
  const panel = await context.newPage();
  await panel.goto(fileUrl("sidepanel.html"));
  await panel.locator("#batchModeButton").click();
  await panel.locator("#batchInput").fill('[{"content":"timber","type":"vocab","sample":"They used untreated timber."}]');
  await panel.locator("#parseBatch").click();
  await panel.getByRole("button", { name: "IELTS化出题" }).click();
  assert.equal(await panel.locator("#ankiFeature").isHidden(), true);
  assert.equal(await panel.locator("#ieltsSettings").getAttribute("open"), "");
  await panel.locator("#minimaxApiKey").fill("fixture-key");
  await panel.locator("#ieltsSettings summary").click();
  state.denyExtraction = true;
  await panel.getByRole("button", { name: "读取当前网页" }).click();
  await panel.waitForFunction(() => document.querySelector("#extractStatus").textContent.includes("无法读取"));
  state.denyExtraction = false;
  await panel.getByRole("button", { name: "读取当前网页" }).click();
  await panel.waitForFunction(() => document.querySelector("#articleTitle").value.length > 0);
  assert.equal(await panel.locator("#articleTitle").inputValue(), title);
  assert.equal(await panel.locator("#articleText").inputValue(), paragraphs.join("\n\n"));
  assert.equal(state.chats.length, 0);
  assert.equal(await panel.evaluate(() => document.documentElement.scrollWidth > innerWidth), false);
  if (process.env.IELTS_SCREENSHOT_DIR) await panel.screenshot({ path: path.join(process.env.IELTS_SCREENSHOT_DIR, "ielts-panel.png"), fullPage: true });

  state.invalidQuote = true;
  await panel.getByRole("button", { name: "直接生成", exact: true }).click();
  await panel.locator("#generateIelts").click();
  await panel.waitForFunction(() => document.querySelector("#ieltsStatus").textContent.includes("引用无法"));
  assert.equal(await panel.locator("#startIelts").isHidden(), true);
  state.invalidQuote = false;
  await panel.locator("#generateIelts").click();
  await panel.locator("#startIelts").waitFor();
  assert.deepEqual(Object.keys(state.chats.at(-1)).sort(), ["groupCount", "paragraphs", "questionCount"]);
  assert.deepEqual(state.chats.at(-1).paragraphs.map(entry => entry.text), paragraphs);

  const tab = context.waitForEvent("page");
  await panel.locator("#startIelts").click();
  const practice = await tab;
  await practice.setViewportSize({ width: 1280, height: 830 });
  await practice.locator("#practiceApp").waitFor();
  assert.equal(await practice.locator("#questionNavigation button").count(), 12);
  assert.equal(await practice.locator("#passageTitle").textContent(), title);
  assert.equal(await practice.locator(".question-result:visible").count(), 0);
  assert.equal(state.session.size, 0);
  await practice.locator("#question-1").getByRole("radio", { name: "True" }).check();
  await practice.getByRole("button", { name: "Flag question 1 for review", exact: true }).click();
  assert.equal(await practice.locator("#questionNavigation button").first().getAttribute("data-flagged"), "true");
  await practice.locator("#nextUnanswered").click();
  assert.equal(await practice.evaluate(() => document.activeElement.id), "question-heading-2");
  await practice.locator("#paragraph-1 p").evaluate(node => {
    const range = document.createRange();
    range.setStart(node.firstChild, 0);
    range.setEnd(node.firstChild, 7);
    window.getSelection().addRange(range);
  });
  await practice.getByRole("button", { name: "Highlight selection" }).click();
  assert.equal(await practice.locator(".user-mark").textContent(), "In 2018");
  if (process.env.IELTS_SCREENSHOT_DIR) await practice.screenshot({ path: path.join(process.env.IELTS_SCREENSHOT_DIR, "ielts-practice.png") });
  await practice.locator("#question-5 select").selectOption("iii");
  await practice.getByRole("textbox", { name: "Answer for question 9" }).fill("UNTREATED timber");
  await practice.reload();
  await practice.locator("#practiceApp").waitFor();
  assert.equal(await practice.locator("#attemptProgress").textContent(), "3 of 12 answered");
  assert.equal(await practice.locator(".user-mark").textContent(), "In 2018");
  await practice.locator("#submitPractice").click();
  assert.match(await practice.locator("#submitSummary").textContent(), /9 of 12/);
  await practice.getByRole("button", { name: "Submit answers", exact: true }).click();
  await practice.locator("#resultsSummary").waitFor();
  assert.match(await practice.locator("#resultsScore").textContent(), /3 \/ 12 correct · 25%/);
  await practice.locator("#question-1").getByRole("button", { name: "Locate paragraph A" }).click();
  assert.equal(await practice.locator(".evidence-mark").textContent(), "a vacant rail yard");
  if (process.env.IELTS_SCREENSHOT_DIR) await practice.screenshot({ path: path.join(process.env.IELTS_SCREENSHOT_DIR, "ielts-review.png") });
  assert.deepEqual(state.anki, ["requestPermission"]);

  await panel.getByRole("button", { name: "快速添加到 Anki" }).click();
  assert.equal(await panel.locator(".batch-row").count(), 1);
  assert.equal(await panel.locator("#minimaxApiKey").inputValue(), "fixture-key");
});

test("multi-select derives each limit from MiniMax's answers and submits at the deadline", async t => {
  const { context, state } = await fixture(t);
  const panel = await context.newPage();
  await panel.goto(fileUrl("sidepanel.html"));
  await panel.getByRole("button", { name: "IELTS化出题" }).click();
  await panel.locator("#minimaxApiKey").fill("fixture-key");
  await panel.locator("#articleText").fill(paragraphs.join("\n\n"));
  await panel.locator("#ieltsQuestionCount").selectOption("8");
  await panel.locator("#ieltsDuration").selectOption("12");
  await panel.getByRole("button", { name: "直接生成", exact: true }).click();
  await panel.locator("#generateIelts").click();
  const tab = context.waitForEvent("page");
  await panel.locator("#startIelts").click();
  const page = await tab;
  await page.clock.install();
  await page.locator("#practiceApp").waitFor();
  assert.equal(state.chats.length, 1);
  assert.equal(await page.locator("#selection-instructions-1").textContent(), "Choose 2 answers.");
  assert.equal(await page.locator("#selection-instructions-2").textContent(), "Choose 3 answers.");
  const first = page.locator("#question-1 input");
  await first.nth(0).check();
  assert.equal(await page.locator("#attemptProgress").textContent(), "0 of 8 answered");
  await first.nth(2).check();
  assert.equal(await first.nth(1).isDisabled(), true);
  assert.equal(await page.locator("#attemptProgress").textContent(), "1 of 8 answered");
  const second = page.locator("#question-2 input");
  await second.nth(0).check();
  await second.nth(1).check();
  assert.equal(await page.locator("#attemptProgress").textContent(), "1 of 8 answered");
  assert.equal(await second.nth(3).isEnabled(), true);
  await second.nth(3).check();
  assert.equal(await second.nth(2).isDisabled(), true);
  assert.equal(await page.locator("#attemptProgress").textContent(), "2 of 8 answered");
  await page.locator("#question-3 select").selectOption("B");
  assert.equal(await page.evaluate(() => document.documentElement.scrollWidth > innerWidth), false);
  await page.clock.fastForward("12:01");
  await page.locator("#resultsSummary").waitFor();
  assert.match(await page.locator("#resultsScore").textContent(), /3 \/ 8 correct.*Time limit reached/);
  await page.locator("#question-3").getByRole("button", { name: "Locate paragraph B" }).click();
  assert.equal(await page.locator(".evidence-mark").textContent(), "set their observations aside on rainy days");
  assert.equal(await first.nth(2).isDisabled(), true);
});

test("IELTS falls back once on HTTP 404 and keeps authentication failures safe to display", async t => {
  const { context, state } = await fixture(t);
  const panel = await context.newPage();
  await panel.goto(fileUrl("sidepanel.html"));
  await panel.getByRole("button", { name: "IELTS化出题" }).click();
  await panel.locator("#minimaxApiKey").fill("fixture-key");
  await panel.locator("#articleText").fill(paragraphs.join("\n\n"));
  await panel.getByRole("button", { name: "直接生成", exact: true }).click();
  const generate = panel.locator("#generateIelts");
  const status = panel.locator("#ieltsStatus");

  state.chatFailures.push({ status: 404, payload: { error: { code: "model_not_found" } } });
  await generate.click();
  await panel.locator("#startIelts").waitFor();
  assert.deepEqual(state.models, ["MiniMax-M3.1-Flash", "MiniMax-M3"]);
  assert.deepEqual(state.chats[0], state.chats[1]);

  const requestId = "0123456789abcdef0123456789abcdef";
  state.chatFailures.push({
    status: 401, payload: { error: { message: "provider echoed fixture-key" }, request_id: requestId }
  });
  await generate.click();
  await panel.waitForFunction(() => document.querySelector("#ieltsStatus").textContent.includes("鉴权失败"));
  assert.deepEqual(state.models, ["MiniMax-M3.1-Flash", "MiniMax-M3", "MiniMax-M3.1-Flash"]);
  const message = await status.textContent();
  assert.match(message, new RegExp(requestId));
  assert.doesNotMatch(message, /fixture-key/);
  assert.equal(await panel.locator("#startIelts").isVisible(), true);
});

test("custom generation plans once, retries only the failed group, and starts after all reviews", async t => {
  const { context, state } = await fixture(t);
  const panel = await context.newPage();
  await panel.goto(fileUrl("sidepanel.html"));
  await panel.getByRole("button", { name: "IELTS化出题" }).click();
  await panel.locator("#minimaxApiKey").fill("fixture-key");
  await panel.locator("#articleText").fill(paragraphs.join("\n\n"));
  assert.equal(await panel.locator("#ieltsCustomMode").getAttribute("aria-pressed"), "true");
  await panel.getByRole("button", { name: "生成题型列表", exact: true }).click();
  const plan = panel.locator("#ieltsPlan");
  await plan.waitFor();
  const rows = plan.locator(".ielts-plan-row");
  assert.equal(await rows.count(), 3);
  assert.equal(await plan.getByRole("heading", { level: 2 }).textContent(), "题型列表 · 0/3 组通过");
  assert.equal(await panel.locator("#startIelts").isHidden(), true);
  assert.equal(state.chats.length, 1);

  const first = rows.nth(0);
  await first.getByRole("button", { name: "生成 事实判断", exact: true }).click();
  const reviewToggle = first.getByRole("button", { name: "审核题目和答案", exact: true });
  const approve = first.getByRole("button", { name: "确认通过", exact: true });
  await approve.waitFor();
  const toggleBounds = await reviewToggle.boundingBox();
  const approveBounds = await approve.boundingBox();
  const questionBounds = await first.locator(".ielts-review-question").first().boundingBox();
  assert.ok(approveBounds.x >= toggleBounds.x + toggleBounds.width && approveBounds.y < questionBounds.y);
  await reviewToggle.click();
  assert.equal(await approve.isHidden(), true);
  await reviewToggle.click();
  assert.equal(await first.locator(".ielts-review-question").count(), 4);
  assert.match(await first.locator(".ielts-review-question").first().textContent(), /答案 · True.*a vacant rail yard/);
  assert.equal(await panel.locator("#startIelts").isHidden(), true);
  if (process.env.IELTS_SCREENSHOT_DIR) await panel.screenshot({ path: path.join(process.env.IELTS_SCREENSHOT_DIR, "ielts-custom-review.png"), fullPage: true });
  await approve.click();

  const headings = rows.nth(1);
  state.invalidGroup = "headings";
  await headings.getByRole("button", { name: "生成 段落标题匹配", exact: true }).click();
  await headings.getByRole("button", { name: "重试生成 段落标题匹配", exact: true }).waitFor();
  assert.match(await headings.locator(".ielts-group-status").textContent(), /引用无法/);
  assert.match(await first.locator(".ielts-group-status").textContent(), /✓ 审核通过/);

  const gaps = rows.nth(2);
  await gaps.getByRole("button", { name: "生成 句子填空", exact: true }).click();
  await gaps.getByRole("button", { name: "确认通过", exact: true }).click();
  await panel.getByRole("button", { name: "直接生成", exact: true }).click();
  assert.equal(await plan.isHidden(), true);
  assert.equal(await panel.locator("#generateIelts").textContent(), "生成题目");
  await panel.getByRole("button", { name: "自定义生成", exact: true }).click();
  assert.match(await plan.getByRole("heading", { level: 2 }).textContent(), /2\/3/);
  assert.equal(await panel.locator("#startIelts").isHidden(), true);

  state.invalidGroup = null;
  await headings.getByRole("button", { name: "重试生成 段落标题匹配", exact: true }).click();
  await headings.getByRole("button", { name: "确认通过", exact: true }).waitFor();
  assert.equal(await panel.locator("#startIelts").isHidden(), true);
  await headings.getByRole("button", { name: "确认通过", exact: true }).click();
  assert.equal(await plan.getByRole("heading", { level: 2 }).textContent(), "题型列表 · 3/3 组通过");
  assert.deepEqual(state.chats.map(chat => chat.type ?? "plan"), ["plan", "facts", "headings", "sentence", "headings"]);
  assert.ok(state.chats.at(-1).previousPrompts.some(prompt => prompt.startsWith("The beds")));
  assert.equal(await panel.evaluate(() => document.documentElement.scrollWidth > innerWidth), false);
  if (process.env.IELTS_SCREENSHOT_DIR) await panel.screenshot({ path: path.join(process.env.IELTS_SCREENSHOT_DIR, "ielts-custom-ready.png"), fullPage: true });

  const opened = context.waitForEvent("page");
  await panel.locator("#startIelts").click();
  const practice = await opened;
  await practice.locator("#practiceApp").waitFor();
  assert.equal(await practice.locator("#questionNavigation button").count(), 12);
  assert.deepEqual(await practice.locator("#questionGroups h3").allTextContents(), ["Questions 1–4", "Questions 5–8", "Questions 9–12"]);
  assert.match(await practice.locator("#question-5").textContent(), /Paragraph A/);
  assert.equal(await practice.locator(".question-result:visible").count(), 0);
  await panel.locator("#ieltsQuestionCount").selectOption("8");
  assert.equal(await plan.isHidden(), true);
  assert.equal(await panel.locator("#startIelts").isHidden(), true);
});

test("mouse selections open an annotation menu and notes stay attached after reload", async t => {
  const { context, state } = await fixture(t);
  const id = "01234567-0010-4000-8000-001122334455";
  state.session.set("ielts-practice:" + id, {
    title, paragraphs, groups: parsePractice(JSON.stringify(fixturePractice()), paragraphs, 12),
    questionCount: 12, duration: 0
  });
  const page = await context.newPage();
  await page.setViewportSize({ width: 1280, height: 830 });
  await page.goto(fileUrl("ielts-practice.html") + "?id=" + id);
  await page.locator("#practiceApp").waitFor();
  const passage = page.locator("#paragraph-1 p");
  const menu = page.locator("#annotationMenu");

  async function dragText(text) {
    const { start, finish } = await passage.evaluate((paragraph, text) => {
      const walker = document.createTreeWalker(paragraph, NodeFilter.SHOW_TEXT);
      let offset = paragraph.textContent.indexOf(text);
      for (let node = walker.nextNode(); node; node = walker.nextNode()) {
        if (offset < node.length) {
          const range = document.createRange();
          range.setStart(node, offset);
          range.setEnd(node, offset + text.length);
          const rects = Array.from(range.getClientRects());
          const first = rects[0];
          const last = rects.at(-1);
          return {
            start: { x: first.left + 0.2, y: (first.top + first.bottom) / 2 },
            finish: { x: last.right - 0.2, y: (last.top + last.bottom) / 2 }
          };
        }
        offset -= node.length;
      }
    }, text);
    await page.mouse.move(start.x, start.y);
    await page.mouse.down();
    await page.mouse.move(finish.x, finish.y, { steps: 8 });
    await page.mouse.up();
    await menu.waitFor();
    const box = await menu.boundingBox();
    assert.ok(Math.abs(box.y - finish.y) < 90);
    assert.ok(Math.abs(box.x - finish.x) < 60);
  }

  await dragText("In 2018");
  if (process.env.IELTS_SCREENSHOT_DIR) {
    await page.screenshot({ path: path.join(process.env.IELTS_SCREENSHOT_DIR, "ielts-annotation-menu.png") });
  }
  await menu.getByRole("button", { name: "Highlight", exact: true }).click();
  assert.equal(await passage.locator(".user-mark").textContent(), "In 2018");

  await dragText("a vacant rail yard");
  await menu.getByRole("button", { name: "Notes", exact: true }).click();
  const editor = page.getByRole("dialog", { name: "Reading note" });
  const noteText = editor.getByRole("textbox", { name: "Note text" });
  assert.equal(await passage.locator(".note-mark").textContent(), "a vacant rail yard");
  assert.equal(await passage.locator(".note-indicator").count(), 0);
  await noteText.fill("Former site use — match this with railway land.");
  await editor.getByRole("button", { name: "Save note" }).click();
  const marker = passage.getByRole("button", { name: "Open note in paragraph A" });
  assert.equal(await marker.evaluate(button => button.previousSibling.textContent), "a vacant rail yard");
  assert.equal(await passage.textContent(), paragraphs[0]);
  assert.equal(await editor.isHidden(), true);

  await page.reload();
  await marker.click();
  assert.equal(await noteText.inputValue(), "Former site use — match this with railway land.");
  await noteText.fill("Updated note on site history.");
  await editor.getByRole("button", { name: "Save note" }).click();
  await page.getByRole("button", { name: "Clear highlights" }).click();
  assert.equal(await passage.locator(".user-mark").count(), 0);
  assert.equal(await passage.locator(".note-mark").textContent(), "a vacant rail yard");

  await page.evaluate(() => {
    const tail = document.querySelector("#paragraph-1 p").lastChild;
    const head = document.querySelector("#paragraph-2 p").firstChild;
    const range = document.createRange();
    range.setStart(tail, tail.length - "twice a year.".length);
    range.setEnd(head, "The plots".length);
    window.getSelection().addRange(range);
  });
  await menu.getByRole("button", { name: "Notes", exact: true }).click();
  assert.equal(await page.locator("#noteExcerpt").textContent(), "twice a year. The plots");
  assert.equal(await page.locator("#paragraph-2 .note-mark").textContent(), "The plots");
  await editor.getByRole("button", { name: "Cancel", exact: true }).click();
  assert.equal(await page.locator("#paragraph-2 .note-mark").count(), 0);

  await page.locator("#submitPractice").click();
  await page.getByRole("button", { name: "Submit answers", exact: true }).click();
  await page.locator("#resultsSummary").waitFor();
  await page.setViewportSize({ width: 360, height: 880 });
  await marker.click();
  assert.equal(await noteText.inputValue(), "Updated note on site history.");
  const box = await editor.boundingBox();
  assert.ok(box.x >= 8 && box.x + box.width <= 352);
  if (process.env.IELTS_SCREENSHOT_DIR) {
    await page.screenshot({ path: path.join(process.env.IELTS_SCREENSHOT_DIR, "ielts-note-editor.png") });
  }
  await editor.getByRole("button", { name: "Delete", exact: true }).click();
  assert.equal(await marker.count(), 0);
  assert.equal(await passage.locator(".note-mark").count(), 0);
  assert.equal(await passage.textContent(), paragraphs[0]);
  assert.deepEqual(state.chats, []);
  assert.deepEqual(state.anki, []);
});

test("removing a clicked highlight preserves other highlights and notes", async t => {
  const { context } = await fixture(t);
  const id = "11234567-0010-4000-8000-001122334455";
  const words = ["In 2018", "a vacant rail yard", "untreated timber"];
  const offsets = words.map(word => {
    const start = paragraphs[0].indexOf(word);
    return [start, start + word.length];
  });
  const [first, second, note] = offsets;
  const attempt = {
    practice: { title, paragraphs, groups: parsePractice(JSON.stringify(fixturePractice()), paragraphs, 12), questionCount: 12, duration: 0 },
    startedAt: Date.now(), answers: {}, flagged: {}, finishedAt: null,
    highlights: { 1: [first, second] },
    notes: [{ id: "existing", text: "Garden construction", ranges: [{ number: 1, start: note[0], end: note[1] }] }]
  };
  const page = await context.newPage();
  await page.addInitScript(({ id, attempt }) => {
    const key = "ielts-practice:" + id;
    if (!sessionStorage.getItem(key)) sessionStorage.setItem(key, JSON.stringify(attempt));
  }, { id, attempt });
  await page.goto(fileUrl("ielts-practice.html") + "?id=" + id);
  await page.locator("#practiceApp").waitFor();
  const passage = page.locator("#paragraph-1 p");
  const menu = page.locator("#annotationMenu");
  const remove = menu.getByRole("button", { name: "Remove highlight" });
  const mark = text => passage.getByRole("button", { name: text + " (highlighted)", exact: true });

  await mark(words[0]).click();
  await remove.waitFor();
  assert.equal(await menu.getByRole("button", { name: "Notes" }).isVisible(), false);
  const box = await remove.boundingBox();
  assert.ok(box.x >= 8 && box.x + box.width <= 352);
  if (process.env.IELTS_SCREENSHOT_DIR) {
    await page.screenshot({ path: path.join(process.env.IELTS_SCREENSHOT_DIR, "ielts-remove-highlight.png") });
  }
  await remove.click();
  assert.deepEqual(await passage.locator(".user-mark").allTextContents(), [words[1]]);
  assert.equal(await passage.locator(".note-mark").textContent(), words[2]);
  assert.equal(await passage.locator(".note-indicator").count(), 1);

  await page.reload();
  await mark(words[1]).evaluate(node => {
    const range = document.createRange();
    range.setStart(node.firstChild, "a ".length);
    range.setEnd(node.firstChild, "a vacant rail".length);
    window.getSelection().addRange(range);
  });
  await menu.getByRole("button", { name: "Highlight", exact: true }).click();
  await mark("vacant rail").click();
  await remove.click();
  assert.deepEqual(await passage.locator(".user-mark").allTextContents(), [words[1]]);

  await mark(words[1]).press("Enter");
  await remove.press("Enter");
  assert.equal(await passage.locator(".user-mark").count(), 0);
  assert.equal(await page.locator("#clearHighlights").isHidden(), true);
  assert.equal(await passage.locator(".note-mark").textContent(), words[2]);
  assert.equal(await passage.textContent(), paragraphs[0]);
});

test("question text supports highlights and notes without changing answer controls", async t => {
  const { context, state } = await fixture(t);
  const id = "21234567-0010-4000-8000-001122334455";
  state.session.set("ielts-practice:" + id, {
    title, paragraphs, groups: parsePractice(JSON.stringify(fixturePractice()), paragraphs, 12),
    questionCount: 12, duration: 0
  });
  const page = await context.newPage();
  page.setDefaultTimeout(6000);
  await page.setViewportSize({ width: 1280, height: 830 });
  await page.goto(fileUrl("ielts-practice.html") + "?id=" + id);
  await page.locator("#practiceApp").waitFor();
  const menu = page.locator("#annotationMenu");
  const editor = page.getByRole("dialog", { name: "Reading note" });
  const noteText = editor.getByRole("textbox", { name: "Note text" });

  async function highlight(locator, text) {
    await locator.scrollIntoViewIfNeeded();
    await locator.evaluate((node, phrase) => {
      const offset = node.textContent.indexOf(phrase);
      const range = document.createRange();
      range.setStart(node.firstChild, offset);
      range.setEnd(node.firstChild, offset + phrase.length);
      const selection = window.getSelection();
      selection.removeAllRanges();
      selection.addRange(range);
    }, text);
    await menu.getByRole("button", { name: "Highlight", exact: true }).click();
  }

  const prompt = page.locator("#question-prompt-1");
  await highlight(prompt, "land previously used");
  assert.equal(await prompt.locator(".user-mark").textContent(), "land previously used");
  const instructions = page.locator(".group-facts .question-instructions");
  await highlight(instructions, "contradicts the passage");
  assert.equal(await instructions.locator(".user-mark").textContent(), "contradicts the passage");

  const passage = page.locator("#paragraph-1 p");
  await highlight(passage, "In 2018");
  await page.getByRole("button", { name: "Clear highlights" }).click();
  assert.equal(await passage.locator(".user-mark").count(), 0);
  assert.equal(await prompt.locator(".user-mark").count(), 1);
  assert.equal(await instructions.locator(".user-mark").count(), 1);

  const option = page.locator("#question-1 .answer-option").first();
  const radio = option.getByRole("radio", { name: "True" });
  const box = await option.locator("span").boundingBox();
  await page.mouse.move(box.x + 0.2, box.y + box.height / 2);
  await page.mouse.down();
  await page.mouse.move(box.x + box.width - 0.2, box.y + box.height / 2, { steps: 6 });
  await page.mouse.up();
  assert.equal(await radio.isChecked(), false);
  await menu.getByRole("button", { name: "Notes", exact: true }).click();
  await noteText.fill("Check the former use of the site.");
  await editor.getByRole("button", { name: "Save note" }).click();
  const noteMarker = option.getByRole("button", { name: "Open note in question 1" });
  await noteMarker.click();
  assert.equal(await noteText.inputValue(), "Check the former use of the site.");
  assert.equal(await radio.isChecked(), false);
  await editor.getByRole("button", { name: "Cancel", exact: true }).click();
  await option.locator(".note-mark").click();
  assert.equal(await radio.isChecked(), true);

  const fill = page.locator("#question-9 .text-answer");
  await fill.fill("untreated timber");
  await highlight(page.locator("#question-prompt-9 span").first(), "beds were made");
  assert.equal(await fill.inputValue(), "untreated timber");

  await page.reload();
  assert.equal(await prompt.locator(".user-mark").textContent(), "land previously used");
  assert.equal(await page.locator("#question-prompt-9 .user-mark").textContent(), "beds were made");
  assert.equal(await fill.inputValue(), "untreated timber");
  assert.equal(await radio.isChecked(), true);
  await page.locator("#submitPractice").click();
  await page.getByRole("button", { name: "Submit answers", exact: true }).click();
  await page.locator("#resultsSummary").waitFor();
  assert.match(await page.locator("#resultsScore").textContent(), /2 \/ 12 correct/);
  assert.equal(await radio.isDisabled(), true);

  await page.setViewportSize({ width: 360, height: 880 });
  await noteMarker.click();
  assert.equal(await noteText.inputValue(), "Check the former use of the site.");
  const popup = await editor.boundingBox();
  assert.ok(popup.x >= 8 && popup.x + popup.width <= 352);
  if (process.env.IELTS_SCREENSHOT_DIR) {
    await page.screenshot({ path: path.join(process.env.IELTS_SCREENSHOT_DIR, "ielts-question-note.png") });
  }
  await editor.getByRole("button", { name: "Delete", exact: true }).click();
  await prompt.locator(".user-mark").click();
  await menu.getByRole("button", { name: "Remove highlight" }).click();
  assert.equal(await prompt.locator(".user-mark").count(), 0);
  assert.equal(await instructions.locator(".user-mark").count(), 1);
  assert.equal(await radio.isChecked(), true);
});

test("practice divider resizes both panes, restores its width, and hides in a narrow window", async t => {
  const { context, state } = await fixture(t);
  const id = "31234567-0010-4000-8000-001122334455";
  state.session.set("ielts-practice:" + id, {
    title, paragraphs, groups: parsePractice(JSON.stringify(fixturePractice()), paragraphs, 12),
    questionCount: 12, duration: 0
  });
  const page = await context.newPage();
  await page.setViewportSize({ width: 1280, height: 830 });
  await page.goto(fileUrl("ielts-practice.html") + "?id=" + id);
  const divider = page.getByRole("separator", { name: "Reading passage width" });
  await divider.waitFor();
  const passageWidth = async () => (await page.locator("#readingPane").boundingBox()).width;
  const questionWidth = async () => (await page.locator(".question-pane").boundingBox()).width;
  const initialPassage = await passageWidth();
  const initialQuestions = await questionWidth();
  const box = await divider.boundingBox();
  const x = box.x + box.width / 2;
  const y = box.y + box.height / 2;
  await page.mouse.move(x, y);
  await page.mouse.down();
  await page.mouse.move(x + 150, y, { steps: 8 });
  assert.ok((await passageWidth()) > initialPassage + 140);
  assert.ok((await questionWidth()) < initialQuestions - 140);
  await page.mouse.up();
  assert.equal(await page.locator(".is-resizing").count(), 0);
  const draggedWidth = await passageWidth();

  await page.reload();
  await divider.waitFor();
  assert.ok(Math.abs(await passageWidth() - draggedWidth) < 2);
  await divider.press("ArrowLeft");
  assert.ok((await passageWidth()) < draggedWidth - 30);
  const adjustedWidth = await passageWidth();

  await page.setViewportSize({ width: 760, height: 830 });
  await divider.press("Home");
  assert.ok((await passageWidth()) >= 260);
  await divider.press("End");
  assert.ok((await questionWidth()) >= 260);
  assert.equal(await page.evaluate(() => document.documentElement.scrollWidth > innerWidth), false);

  await page.setViewportSize({ width: 360, height: 880 });
  assert.equal(await page.locator("#paneDivider").isHidden(), true);
  assert.equal(await page.evaluate(() => document.documentElement.scrollWidth > innerWidth), false);
  await page.setViewportSize({ width: 1280, height: 830 });
  await divider.waitFor();
  assert.ok((await passageWidth()) > adjustedWidth);

  await page.locator("#submitPractice").click();
  await page.getByRole("button", { name: "Submit answers", exact: true }).click();
  await page.locator("#resultsSummary").waitFor();
  const reviewWidth = await passageWidth();
  await divider.press("ArrowLeft");
  assert.ok((await passageWidth()) < reviewWidth);
  if (process.env.IELTS_SCREENSHOT_DIR) {
    await page.screenshot({ path: path.join(process.env.IELTS_SCREENSHOT_DIR, "ielts-pane-divider.png") });
  }
});
