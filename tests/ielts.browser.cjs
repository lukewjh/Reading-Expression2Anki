const { test, before, after } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs/promises");
const path = require("node:path");
const { pathToFileURL } = require("node:url");
const { chromium } = require(process.env.PLAYWRIGHT_MODULE || "playwright");
const { paragraphs, fixturePractice, fixtureShortPractice } = require("./ielts-fixture.cjs");
const { countWords, parsePractice } = require("../ielts-core.js");
const generatedCache = require("../ielts-generated-cache.js");

const title = "A railway turned into a garden";
const subtitle = "How the garden was built";
const fileUrl = name => pathToFileURL(path.resolve(__dirname, "..", name)).href;
const articleUrl = "https://reading.example/garden";
const practiceOrigin = new URL(articleUrl).origin;
let browser;
before(async () => {
  browser = await chromium.launch({ headless: true, ...(process.env.BROWSER_EXECUTABLE ? { executablePath: process.env.BROWSER_EXECUTABLE } : {}) });
});
after(async () => { await browser?.close(); });

async function fixture(t, { articleParagraphs = paragraphs, directPractice, floating = false, blockFrame = false, articleMarks = false } = {}) {
  const context = await browser.newContext({ viewport: { width: 360, height: 880 } });
  const errors = [];
  const groupGates = new Map();
  const groupReleases = [];
  context.on("page", page => page.on("pageerror", error => errors.push(error.message)));
  t.after(async () => {
    for (const release of groupReleases) release();
    await context.close();
    assert.deepEqual(errors, []);
  });
  const state = {
    chats: [], models: [], chatFailures: [], anki: [],
    session: new Map(), local: new Map(), denyExtraction: false, invalidQuote: false, invalidGroup: null, factsPrompt: null,
    async setLocal(values) {
      const changes = {};
      for (const [key, value] of Object.entries(values)) {
        changes[key] = { oldValue: state.local.get(key), newValue: value };
        state.local.set(key, value);
      }
      const frames = context.pages().flatMap(page => page.frames());
      await Promise.allSettled(frames.map(frame => frame.evaluate(changes => window.deliverStorageChange?.(changes), changes)));
    },
    holdGroup(type) {
      let release;
      groupGates.set(type, new Promise(resolve => { release = resolve; }));
      groupReleases.push(release);
      return release;
    }
  };
  await context.route("**/*", async route => {
    const request = route.request();
    if (request.url().startsWith("file:")) return route.continue();
    const url = new URL(request.url());
    if (floating && url.origin === practiceOrigin && url.pathname.startsWith("/ielts-")) {
      const name = url.pathname.slice(1);
      const types = { html: "text/html", js: "text/javascript", css: "text/css" };
      assert.match(name, /^ielts-[a-z-]+\.(html|js|css)$/);
      return route.fulfill({ contentType: types[name.split(".").at(-1)], body: await fs.readFile(new URL(fileUrl(name))) });
    }
    if (request.url() === articleUrl) {
      return route.fulfill({
        contentType: "text/html",
        headers: { "content-security-policy": blockFrame ? "style-src 'none'; frame-src 'none'" : "style-src 'none'" },
        body: `<!doctype html><title>Garden · Reading example</title>
          <nav><p>Ignore navigation links and related articles.</p></nav>
          <main><article><h1>${title}</h1><h2>${subtitle}</h2>${articleParagraphs.map(text => `<p>${text}</p>`).join("")}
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
        await groupGates.get(input.type);
        const groups = directPractice ? structuredClone(directPractice.groups) : [...fixturePractice().groups, ...fixtureShortPractice().groups];
        const group = groups.find(group => group.type === input.type);
        if (state.invalidGroup === input.type) group.items[0].evidence[0].quote = "A fake quotation";
        if (input.type === "facts" && state.factsPrompt) group.items[0].prompt = state.factsPrompt;
        delete group.type;
        return respond({ choices: [{ message: { content: JSON.stringify(group) } }] });
      }
      const output = directPractice ?? (input.questionCount === 8 ? fixtureShortPractice() : fixturePractice());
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
  await articlePage.setViewportSize({ width: 960, height: 700 });
  await context.exposeBinding("simulateScripting", async (_, tabId, source, args, files) => {
    assert.equal(tabId, 42);
    if (state.denyExtraction) throw new Error("No access to this tab");
    if (files) {
      if (!floating && files.includes("ielts-floating.js")) throw new Error("Floating frame unavailable in this fixture");
      if (!articleMarks && files.includes("ielts-page-annotations.js")) throw new Error("Page annotation disabled in this fixture");
      for (const file of files) await articlePage.evaluate(await fs.readFile(new URL(fileUrl(file)), "utf8"));
      return;
    }
    const call = `(${source})(...${JSON.stringify(args ?? [])})`;
    return articlePage.evaluate(call);
  });
  await context.exposeBinding("simulateActivation", (_, tabId) => { state.activatedTab = tabId; });
  await context.exposeBinding("simulateCloseSidePanel", (_, options) => { state.closedSidePanel = options.windowId; });
  await context.exposeBinding("loadFloatingPractice", ({ frame }, { id }) => {
    const practice = state.session.get("ielts-floating:42");
    return frame.url().startsWith(practiceOrigin + "/ielts-practice.html") && practice?.id === id ? practice : null;
  });
  await context.exposeBinding("messageArticle", (_, tabId, message) => {
    assert.equal(tabId, 42);
    return articlePage.evaluate(message => window.deliverMessage(message), message);
  });
  await context.exposeBinding("activeTab", () => state.activeTab ?? 42);
  await context.exposeBinding("activePageUrl", () => state.activeUrl ?? articlePage.url());
  await context.exposeBinding("readSession", (_, key) => ({ [key]: state.session.get(key) }));
  await context.exposeBinding("writeSession", (_, values) => {
    for (const [key, value] of Object.entries(values)) state.session.set(key, value);
  });
  await context.exposeBinding("removeSession", (_, key) => { state.session.delete(key); });
  await context.exposeBinding("readLocal", (_, key) => typeof key === "string" ? { [key]: state.local.get(key) } : {});
  await context.exposeBinding("writeLocal", (_, values) => state.setLocal(values));
  await context.exposeBinding("generatedChange", async (_, { key, change }) => {
    const updated = generatedCache.apply(state.local.get(key), change);
    if (updated) await state.setLocal({ [key]: updated });
    return updated;
  });
  await context.exposeBinding("pageCache", async (_, message) => {
    const key = "ielts-page-marks:fixture";
    const cache = state.local.get(key) ?? { highlights: [], notes: [] };
    if (message.type === "ielts-page-marks-change") {
      const items = cache[message.field].filter(mark => mark.id !== message.mark.id);
      if (!message.remove) items.push(message.mark);
      await state.setLocal({ [key]: { ...cache, [message.field]: items } });
    }
    return { key, cache };
  });
  await context.addInitScript(({ articleUrl, practiceOrigin }) => {
    const listeners = [];
    const storageListeners = [];
    window.deliverStorageChange = changes => {
      for (const listener of storageListeners) listener(changes, "local");
    };
    window.deliverMessage = message => {
      let response;
      for (const listener of listeners) listener(message, { id: "fixture" }, value => { response = value; });
      return response;
    };
    window.chrome = {
      storage: {
        local: { get: window.readLocal, set: window.writeLocal, remove: async () => {} },
        session: { get: window.readSession, set: window.writeSession, remove: window.removeSession },
        onChanged: { addListener(listener) { storageListeners.push(listener); } }
      },
      runtime: {
        id: "fixture",
        onMessage: { addListener(listener) { listeners.push(listener); } },
        getURL: name => new URL(name, location.href === articleUrl ? practiceOrigin : location.href).href,
        sendMessage: message => {
          if (message.type === "ielts-floating-open") return window.loadFloatingPractice(message);
          if (message.type === "ielts-generated-change") return window.generatedChange(message);
          if (message.type.startsWith("ielts-page-marks-")) return window.pageCache(message);
          return Promise.resolve();
        }
      },
      sidePanel: { close: window.simulateCloseSidePanel },
      tabs: {
        query: async () => [{ id: await window.activeTab(), url: await window.activePageUrl() }], update: window.simulateActivation,
        get: async tabId => ({ id: tabId, windowId: 7 }), sendMessage: window.messageArticle,
        onActivated: { addListener(listener) { window.notifyTabActivated = listener; } },
        onUpdated: { addListener() {} }
      },
      scripting: {
        executeScript: async ({ target, func, args, files }) => [{ result: await window.simulateScripting(target.tabId, func?.toString(), args, files) }]
      }
    };
  }, { articleUrl, practiceOrigin });
  await articlePage.goto(articleUrl);
  return { context, state, articlePage };
}

async function usePastedPassage(panel) {
  await panel.locator("#manualArticle summary").click();
  await panel.locator("#articleText").fill(paragraphs.join("\n\n"));
  await panel.locator("#useArticleText").click();
}

test("IELTS clips the chosen blocks and keeps narrow-panel practice beside the original article", async t => {
  const { context, state, articlePage } = await fixture(t);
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
  assert.equal(await panel.locator("#ieltsForm").isHidden(), true);
  state.denyExtraction = true;
  await panel.getByRole("button", { name: "开始剪藏" }).click();
  await panel.waitForFunction(() => document.querySelector("#extractStatus").textContent.includes("无法读取"));
  state.denyExtraction = false;
  await panel.getByRole("button", { name: "开始剪藏" }).click();
  await panel.locator("#finishClip").waitFor();
  await panel.locator("#finishClip").click();
  await panel.waitForFunction(() => document.querySelector("#extractStatus").textContent.includes("至少选择"));
  await articlePage.locator("h1").click();
  await articlePage.locator("h2").click();
  const body = articlePage.locator("article > p:visible");
  for (let index = paragraphs.length - 1; index >= 0; index--) await body.nth(index).click();
  await body.first().click();
  await body.first().click();
  await panel.locator("#finishClip").click();
  await panel.locator("#ieltsForm").waitFor();
  assert.equal(await panel.locator("#clipTitle").textContent(), title);
  assert.equal(await panel.locator("#clipBlocks").isHidden(), true);
  await panel.locator("#clipPreview summary").click();
  assert.equal(await panel.locator("#clipBlocks h3").textContent(), subtitle);
  assert.deepEqual((await panel.locator("#clipBlocks p").allTextContents()).map(text => text.slice(4)), paragraphs);
  await panel.locator("#clipPreview summary").click();
  assert.deepEqual(await articlePage.locator(".marker span").allTextContents(), ["A", "B", "C", "D"]);
  assert.equal(state.chats.length, 0);
  assert.equal(await panel.evaluate(() => document.documentElement.scrollWidth > innerWidth), false);
  if (process.env.IELTS_SCREENSHOT_DIR) await panel.screenshot({ path: path.join(process.env.IELTS_SCREENSHOT_DIR, "ielts-panel.png"), fullPage: true });

  await panel.getByRole("button", { name: "重新选段" }).click();
  await panel.locator("#finishClip").waitFor();
  await body.first().click();
  await panel.locator("#cancelClip").click();
  assert.match(await panel.locator("#articleCount").textContent(), /4 段/);
  state.activeTab = 43;
  await panel.evaluate(() => window.notifyTabActivated());
  await panel.locator("#ieltsForm").waitFor({ state: "hidden" });
  state.activeTab = 42;
  await panel.evaluate(() => window.notifyTabActivated());
  await panel.locator("#ieltsForm").waitFor();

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
  assert.equal(state.chats.at(-1).paragraphs[0].subtitle, subtitle);

  await panel.locator("#startIelts").click();
  const practice = panel.frameLocator("#ieltsPracticeFrame");
  await practice.locator("#practiceApp").waitFor();
  assert.equal(context.pages().length, 2);
  assert.equal(await practice.locator("#questionNavigation button").count(), 12);
  assert.equal(await practice.locator("#passageTitle").textContent(), title);
  assert.equal(await practice.locator(".question-result:visible").count(), 0);
  assert.equal(await practice.locator("#passageScroll").isHidden(), true);
  assert.equal(await practice.locator("body").evaluate(() => document.documentElement.scrollWidth > innerWidth), false);
  await panel.setViewportSize({ width: 320, height: 880 });
  const optionTops = await practice.locator("#question-1 .answer-option").evaluateAll(options =>
    options.map(option => option.getBoundingClientRect().top)
  );
  assert.ok(optionTops[0] < optionTops[1] && optionTops[1] < optionTops[2]);
  assert.equal(await practice.locator(".exam-footer").evaluate(footer => footer.scrollWidth > footer.clientWidth), false);
  if (process.env.IELTS_SCREENSHOT_DIR) await panel.screenshot({ path: path.join(process.env.IELTS_SCREENSHOT_DIR, "ielts-practice-320.png") });
  await panel.setViewportSize({ width: 360, height: 880 });
  assert.equal([...state.session.keys()].some(key => key.startsWith("ielts-practice:")), false);
  await practice.locator("#question-1").getByRole("radio", { name: "True" }).check();
  await practice.getByRole("button", { name: "Flag question 1 for review", exact: true }).click();
  assert.equal(await practice.locator("#questionNavigation button").first().getAttribute("data-flagged"), "true");
  await practice.locator("#nextUnanswered").click();
  assert.equal(await practice.locator("body").evaluate(() => document.activeElement.id), "question-heading-2");
  if (process.env.IELTS_SCREENSHOT_DIR) await panel.screenshot({ path: path.join(process.env.IELTS_SCREENSHOT_DIR, "ielts-practice.png") });
  await practice.locator("#togglePassage").click();
  await practice.locator("#paragraph-1 p").evaluate(node => {
    const range = document.createRange();
    range.setStart(node.firstChild, 0);
    range.setEnd(node.firstChild, 7);
    window.getSelection().addRange(range);
  });
  await practice.getByRole("button", { name: "Highlight selection" }).click();
  assert.equal(await practice.locator(".user-mark").textContent(), "In 2018");
  await practice.locator("#togglePassage").click();
  await practice.locator("#question-5 select").selectOption("iii");
  await practice.getByRole("textbox", { name: "Answer for question 9" }).fill("UNTREATED timber");
  await panel.locator("#closeIeltsPractice").click();
  await panel.getByRole("button", { name: "继续练习" }).click();
  await practice.locator("#practiceApp").waitFor();
  assert.equal(await practice.locator("#attemptProgress").textContent(), "3 of 12 answered");
  assert.equal(await practice.locator(".user-mark").textContent(), "In 2018");
  await practice.locator("#submitPractice").click();
  assert.match(await practice.locator("#submitSummary").textContent(), /9 of 12/);
  await practice.getByRole("button", { name: "Submit answers", exact: true }).click();
  await practice.locator("#resultsSummary").waitFor();
  assert.match(await practice.locator("#resultsScore").textContent(), /3 \/ 12 correct · 25%/);
  await practice.locator("#question-1").getByRole("button", { name: "Locate paragraph A" }).click();
  await articlePage.locator(".marker.emphasized").waitFor();
  assert.equal(await articlePage.locator(".marker.emphasized span").textContent(), "A");
  assert.equal(state.activatedTab, 42);
  assert.equal(await practice.locator("#passageScroll").isHidden(), true);
  if (process.env.IELTS_SCREENSHOT_DIR) await panel.screenshot({ path: path.join(process.env.IELTS_SCREENSHOT_DIR, "ielts-review.png") });
  await articlePage.evaluate(() => { location.hash = "changed-page"; });
  await practice.locator("#question-1").getByRole("button", { name: "Locate paragraph A" }).click();
  await practice.locator(".evidence-mark").waitFor();
  assert.equal(await practice.locator(".evidence-mark").textContent(), "a vacant rail yard");
  assert.deepEqual(state.anki, ["requestPermission"]);

  await panel.getByRole("button", { name: "快速添加到 Anki" }).click();
  assert.equal(await panel.locator(".batch-row").count(), 1);
  assert.equal(await panel.locator("#minimaxApiKey").inputValue(), "fixture-key");
});

test("generated question counts and custom reviews restore after reopening the original page", async t => {
  const { context, articlePage, state } = await fixture(t, { floating: true });
  let panel = await context.newPage();
  await panel.goto(fileUrl("sidepanel.html"));
  await panel.locator("#ieltsFeatureButton").click();
  await panel.locator("#minimaxApiKey").fill("fixture-key");
  await panel.locator("#extractArticle").click();
  await panel.locator("#finishClip").waitFor();
  for (const block of await articlePage.locator("article > p:visible").all()) await block.click();
  await panel.locator("#finishClip").click();
  await panel.locator("#generateIelts").click();
  const facts = panel.locator("#ielts-plan-facts");
  await facts.locator(".ielts-group-generate").click();
  await facts.locator(".ielts-review-toggle").click();
  await facts.locator(".ielts-group-approve").click();
  await panel.locator("#ieltsDirectMode").click();
  await panel.locator("#generateIelts").click();
  await panel.locator("#startIelts").waitFor();
  await panel.locator("#ieltsQuestionCount").selectOption("8");
  await panel.locator("#generateIelts").click();
  await panel.locator("#startIelts").waitFor();
  const oldRequests = state.chats.length;

  await panel.close();
  await articlePage.reload();
  panel = await context.newPage();
  await panel.goto(fileUrl("sidepanel.html"));
  await panel.locator("#ieltsFeatureButton").click();
  await panel.locator("#startIelts").waitFor();
  assert.equal(await panel.locator("#ieltsQuestionCount").inputValue(), "8");
  assert.equal(await panel.locator("#ieltsDirectMode").getAttribute("aria-pressed"), "true");
  assert.equal(state.chats.length, oldRequests);
  await articlePage.locator(".marker span").first().waitFor();
  await panel.locator("#startIelts").click();
  await articlePage.getByRole("button", { name: "题目", exact: true }).click();
  const practice = articlePage.frameLocator("#ielts-floating-frame");
  await practice.locator("#practiceApp").waitFor();
  assert.equal(await practice.locator("#questionNavigation button").count(), 8);

  await panel.locator("#ieltsQuestionCount").selectOption("12");
  await panel.locator("#startIelts").waitFor();
  await panel.locator("#ieltsCustomMode").click();
  const restored = panel.locator("#ielts-plan-facts");
  assert.match(await restored.locator(".ielts-group-status").textContent(), /审核通过/);
  assert.equal(await restored.locator(".ielts-review-toggle").getAttribute("aria-expanded"), "false");
  assert.equal(state.chats.length, oldRequests);

  await panel.locator("#minimaxApiKey").fill("fixture-key");
  const release = state.holdGroup("headings");
  const headings = panel.locator("#ielts-plan-headings");
  await headings.locator(".ielts-group-generate").click();
  await headings.getByRole("button", { name: "生成中… 段落标题匹配", exact: true }).waitFor();
  const key = await generatedCache.keyForPage(articleUrl);
  await state.setLocal({ [key]: generatedCache.apply(state.local.get(key), { type: "clear", revision: "context-menu-clear" }) });
  release();
  await panel.getByRole("button", { name: "生成题型列表", exact: true }).waitFor();
  await panel.waitForFunction(() => !document.getElementById("generateIelts").disabled);
  assert.equal(await panel.locator("#ieltsPlan").isHidden(), true);
  assert.equal(state.local.get(key).latest, undefined);

  await panel.locator("#ieltsDirectMode").click();
  await panel.locator("#generateIelts").click();
  await panel.locator("#startIelts").waitFor();
  await panel.getByRole("button", { name: "清空本页题目缓存" }).click();
  await panel.locator("#startIelts").waitFor({ state: "hidden" });
  assert.equal(state.local.get(key).latest, undefined);
});

test("a clipped passage opens a dockable single-question float at the original viewport width", async t => {
  const { context, articlePage, state } = await fixture(t, { floating: true });
  const panel = await context.newPage();
  await panel.goto(fileUrl("sidepanel.html"));
  await panel.locator("#ieltsFeatureButton").click();
  await panel.locator("#minimaxApiKey").fill("fixture-key");
  await panel.locator("#extractArticle").click();
  await panel.locator("#finishClip").waitFor();
  for (const block of await articlePage.locator("article > p:visible").all()) await block.click();
  await panel.locator("#finishClip").click();
  await panel.locator("#ieltsDirectMode").click();
  await panel.locator("#generateIelts").click();
  const dimensions = () => articlePage.locator("article").evaluate(node => [innerWidth, node.offsetWidth, scrollY]);
  const before = await dimensions();
  await articlePage.clock.install();
  await panel.locator("#startIelts").click();
  const dock = articlePage.getByRole("complementary", { name: "IELTS 浮窗答题" });
  const toggle = dock.getByRole("button", { name: "题目", exact: true });
  await toggle.waitFor();
  const frame = articlePage.locator("#ielts-floating-frame");
  assert.equal(await frame.isHidden(), true);
  await panel.getByRole("button", { name: "继续练习", exact: true }).waitFor();
  assert.equal(state.closedSidePanel, 7);
  assert.deepEqual(await dimensions(), before);

  await articlePage.bringToFront();
  await articlePage.keyboard.press("Control+Shift+Y");
  const practice = articlePage.frameLocator("#ielts-floating-frame");
  await practice.locator("#practiceApp").waitFor();
  assert.equal(await practice.locator(".question-card:visible").count(), 1);
  assert.deepEqual(await dimensions(), before);
  await practice.locator("#question-1").getByRole("radio", { name: "True" }).check();
  await practice.locator("#nextQuestion").click();
  assert.equal(await practice.locator("#question-2").isVisible(), true);
  assert.equal(await practice.locator("#question-1").isHidden(), true);
  await practice.locator("#previousQuestion").press("Control+Shift+Y");
  await frame.waitFor({ state: "hidden" });
  assert.deepEqual(await dimensions(), before);
  await articlePage.clock.fastForward("00:15");
  await toggle.click();
  assert.equal(await practice.locator("#question-2").isVisible(), true);
  const [minutes, seconds] = (await practice.locator("#examTimer").textContent()).split(":").map(Number);
  assert.ok(minutes * 60 + seconds >= 15);
  await practice.locator("#previousQuestion").click();
  assert.equal(await practice.locator("#question-1").getByRole("radio", { name: "True" }).isChecked(), true);
  await dock.getByRole("button", { name: "收起", exact: true }).click();
  await panel.getByRole("button", { name: "继续练习", exact: true }).click();
  await practice.locator("#question-1").waitFor();
  assert.equal(await practice.locator("#question-1").getByRole("radio", { name: "True" }).isChecked(), true);
  assert.equal(state.chats.length, 1);

  const handle = await dock.getByRole("button", { name: "移动", exact: true }).boundingBox();
  await articlePage.mouse.move(handle.x + handle.width / 2, handle.y + handle.height / 2);
  await articlePage.mouse.down();
  await articlePage.mouse.move(95, handle.y + handle.height / 2, { steps: 5 });
  await articlePage.mouse.up();
  assert.ok((await dock.boundingBox()).x <= 15);
  if (process.env.IELTS_SCREENSHOT_DIR) await articlePage.screenshot({ path: path.join(process.env.IELTS_SCREENSHOT_DIR, "ielts-floating.png") });

  await practice.locator("#submitPractice").click();
  await practice.getByRole("button", { name: "Submit answers", exact: true }).click();
  await practice.locator("#question-1").getByRole("button", { name: "Locate paragraph A" }).click();
  await frame.waitFor({ state: "hidden" });
  await articlePage.locator(".marker.emphasized").waitFor();
  await toggle.click();
  assert.match(await practice.locator("#resultsScore").textContent(), /1 \/ 12 correct/);
});

test("original article and question marks restore from their caches and clear separately", async t => {
  const { context, articlePage, state } = await fixture(t, { floating: true, articleMarks: true });
  const panel = await context.newPage();
  await panel.goto(fileUrl("sidepanel.html"));
  await panel.locator("#ieltsFeatureButton").click();
  await panel.locator("#minimaxApiKey").fill("fixture-key");
  await panel.locator("#extractArticle").click();
  await panel.locator("#finishClip").waitFor();
  for (const block of await articlePage.locator("article > p:visible").all()) await block.click();
  await panel.locator("#finishClip").click();
  await articlePage.waitForFunction(() => CSS.highlights.has("ielts-reading-highlight"));

  const firstParagraph = articlePage.locator("article > p").first();
  async function selectText(locator, phrase) {
    await locator.evaluate((node, phrase) => {
      const walker = document.createTreeWalker(node, NodeFilter.SHOW_TEXT);
      for (let text = walker.nextNode(); text; text = walker.nextNode()) {
        const start = text.data.indexOf(phrase);
        if (start < 0) continue;
        const selection = window.getSelection();
        const range = document.createRange();
        range.setStart(text, start);
        range.setEnd(text, start + phrase.length);
        selection.removeAllRanges();
        selection.addRange(range);
        return;
      }
      throw new Error("Missing phrase: " + phrase);
    }, phrase);
  }
  await selectText(firstParagraph, "vacant rail yard");
  await articlePage.getByRole("button", { name: "Highlight", exact: true }).click();
  await articlePage.waitForFunction(() => CSS.highlights.get("ielts-reading-highlight")?.size === 1);
  assert.equal(await firstParagraph.textContent(), paragraphs[0]);
  await selectText(firstParagraph, "untreated timber");
  await articlePage.getByRole("button", { name: "Notes", exact: true }).click();
  await articlePage.getByRole("textbox", { name: "笔记内容" }).fill("Article detail for revision");
  await articlePage.getByRole("button", { name: "保存", exact: true }).click();
  await articlePage.getByRole("button", { name: "打开笔记：untreated timber" }).waitFor();

  await panel.locator("#ieltsDirectMode").click();
  await panel.locator("#generateIelts").click();
  await panel.locator("#startIelts").click();
  const toggle = articlePage.getByRole("button", { name: "题目", exact: true });
  await toggle.click();
  const practice = articlePage.frameLocator("#ielts-floating-frame");
  const prompt = practice.locator("#question-prompt-1");
  await selectText(prompt, "established on land");
  await practice.getByRole("button", { name: "Highlight", exact: true }).click();
  await prompt.locator(".user-mark").waitFor();
  await selectText(prompt, "rail transport");
  await practice.getByRole("button", { name: "Notes", exact: true }).click();
  await practice.getByRole("textbox", { name: "Note text" }).fill("Question note for revision");
  await practice.getByRole("button", { name: "Save note", exact: true }).click();
  const questionNote = prompt.getByRole("button", { name: "Open note in question 1" });
  await questionNote.waitFor();
  const questionKey = state.session.get("ielts-marks-tab:42").key;
  const frame = await (await articlePage.locator("#ielts-floating-frame").elementHandle()).contentFrame();
  await frame.evaluate(() => { sessionStorage.clear(); location.reload(); });
  await prompt.locator(".user-mark").waitFor();
  await questionNote.waitFor();

  const articleKey = "ielts-page-marks:fixture";
  await state.setLocal({ [questionKey]: { ...state.local.get(questionKey), highlights: [] } });
  await prompt.locator(".user-mark").waitFor({ state: "hidden" });
  await questionNote.waitFor();
  assert.equal(await articlePage.evaluate(() => CSS.highlights.get("ielts-reading-highlight").size), 1);

  await articlePage.reload();
  const script = await fs.readFile(new URL(fileUrl("ielts-page-annotations.js")), "utf8");
  await articlePage.evaluate(script);
  await articlePage.evaluate(() => globalThis.IeltsPageAnnotations.enable());
  await articlePage.waitForFunction(() => CSS.highlights.get("ielts-reading-highlight")?.size === 1);
  await state.setLocal({ [articleKey]: { ...state.local.get(articleKey), highlights: [] } });
  await articlePage.waitForFunction(() => CSS.highlights.get("ielts-reading-highlight")?.size === 0);
  await articlePage.getByRole("button", { name: "打开笔记：untreated timber" }).click();
  assert.equal(await articlePage.getByRole("textbox", { name: "笔记内容" }).inputValue(), "Article detail for revision");
});

test("a page that blocks the frame can still open the same practice in the side panel", async t => {
  const { context, articlePage, state } = await fixture(t, { floating: true, blockFrame: true });
  const panel = await context.newPage();
  await panel.goto(fileUrl("sidepanel.html"));
  await panel.locator("#ieltsFeatureButton").click();
  await panel.locator("#minimaxApiKey").fill("fixture-key");
  await panel.locator("#extractArticle").click();
  await panel.locator("#finishClip").waitFor();
  for (const block of await articlePage.locator("article > p:visible").all()) await block.click();
  await panel.locator("#finishClip").click();
  await panel.locator("#ieltsDirectMode").click();
  await panel.locator("#generateIelts").click();
  await panel.locator("#startIelts").click();
  const fallback = panel.frameLocator("#ieltsPracticeFrame");
  await fallback.locator("#practiceApp").waitFor();
  assert.equal(await fallback.locator("#questionNavigation button").count(), 12);
  assert.equal(await articlePage.locator("#ielts-floating-frame").count(), 0);
  assert.equal(state.closedSidePanel, undefined);
  assert.equal(state.session.has("ielts-floating:42"), false);
});

test("continuous clipping keeps separate groups and locates a quote within its original fragments", async t => {
  const firstSplit = paragraphs[0].indexOf("a vacant rail yard");
  const thirdSplit = paragraphs[2].indexOf("A volunteer rota");
  const articleParagraphs = [
    paragraphs[0].slice(0, firstSplit).trim(), paragraphs[0].slice(firstSplit),
    paragraphs[1], paragraphs[2].slice(0, thirdSplit).trim(), paragraphs[2].slice(thirdSplit), paragraphs[3]
  ];
  const { context, state, articlePage } = await fixture(t, { articleParagraphs });
  const panel = await context.newPage();
  await panel.goto(fileUrl("sidepanel.html"));
  await panel.locator("#ieltsFeatureButton").click();
  await panel.locator("#minimaxApiKey").fill("fixture-key");
  await panel.locator("#extractArticle").click();
  await panel.locator("#finishClip").waitFor();

  const continuous = articlePage.getByRole("button", { name: "连续剪藏", exact: true });
  const blocks = articlePage.locator("article > p:visible");
  assert.equal(await continuous.getAttribute("aria-pressed"), "false");
  await continuous.click();
  await articlePage.locator("h1").click();
  await articlePage.locator("h2").click();
  await blocks.nth(1).click();
  await blocks.first().click();
  await blocks.first().click();
  await blocks.first().click();
  assert.match(await articlePage.getByRole("status").textContent(), /连续剪藏中 · 已选 1 段正文/);
  await continuous.click();
  await blocks.nth(2).click();
  await blocks.last().click();
  await continuous.click();
  await blocks.nth(4).click();
  await blocks.nth(3).click();
  assert.match(await articlePage.getByRole("status").textContent(), /连续剪藏中 · 已选 4 段正文/);

  await articlePage.setViewportSize({ width: 360, height: 700 });
  const toolbar = articlePage.getByRole("group", { name: "IELTS 文章剪藏" });
  const toolbarBox = await toolbar.boundingBox();
  assert.ok(toolbarBox.x >= 0 && toolbarBox.x + toolbarBox.width <= 360);
  if (process.env.IELTS_SCREENSHOT_DIR) await articlePage.screenshot({ path: path.join(process.env.IELTS_SCREENSHOT_DIR, "ielts-continuous.png") });
  await articlePage.setViewportSize({ width: 960, height: 700 });
  await panel.locator("#finishClip").click();
  await panel.locator("#ieltsForm").waitFor();
  assert.equal(await panel.locator("#clipTitle").textContent(), title);
  await panel.locator("#clipPreview summary").click();
  assert.equal(await panel.locator("#clipBlocks h3").textContent(), subtitle);
  assert.deepEqual((await panel.locator("#clipBlocks p").allTextContents()).map(text => text.slice(4)), paragraphs);

  await panel.locator("#extractArticle").click();
  await panel.locator("#finishClip").waitFor();
  assert.equal(await continuous.getAttribute("aria-pressed"), "false");
  const mergedMarkers = articlePage.locator(".marker.selected span").filter({ hasText: "正文 A" });
  await mergedMarkers.first().waitFor();
  assert.equal(await mergedMarkers.count(), 2);
  await panel.locator("#finishClip").click();
  await panel.locator("#ieltsDirectMode").click();
  await panel.locator("#generateIelts").click();
  await panel.locator("#startIelts").click();
  assert.deepEqual(state.chats.at(-1).paragraphs.map(block => block.text), paragraphs);

  const practice = panel.frameLocator("#ieltsPracticeFrame");
  await practice.locator("#submitPractice").click();
  await practice.getByRole("button", { name: "Submit answers", exact: true }).click();
  await practice.locator("#question-1").getByRole("button", { name: "Locate paragraph A" }).click();
  const highlights = articlePage.locator(".marker.emphasized");
  await highlights.first().waitFor();
  assert.equal(await highlights.count(), 1);
  assert.equal((await highlights.first().boundingBox()).y, (await blocks.nth(1).boundingBox()).y);

  await practice.locator("#question-5").getByRole("button", { name: "Locate paragraph A" }).click();
  await highlights.nth(1).waitFor();
  assert.deepEqual(await highlights.locator("span").allTextContents(), ["A", "A"]);
  assert.equal(await practice.locator("#passageScroll").isHidden(), true);
});

test("Ctrl toggles continuous clipping and selected badges edit role or paragraph", async t => {
  const { context, articlePage } = await fixture(t);
  const panel = await context.newPage();
  await panel.goto(fileUrl("sidepanel.html"));
  await panel.locator("#ieltsFeatureButton").click();
  await panel.locator("#extractArticle").click();
  await panel.locator("#finishClip").waitFor();

  const continuous = articlePage.getByRole("button", { name: "连续剪藏", exact: true });
  await articlePage.keyboard.press("Control+ArrowRight");
  assert.equal(await continuous.getAttribute("aria-pressed"), "false");
  await panel.keyboard.press("Control");
  await articlePage.getByRole("button", { name: "连续剪藏", exact: true, pressed: true }).waitFor();
  const blocks = articlePage.locator("article > p:visible");
  await articlePage.locator("h1").click();
  await articlePage.locator("h2").click();
  await blocks.nth(0).click();
  await blocks.nth(1).click();
  await articlePage.keyboard.press("Control");
  assert.equal(await continuous.getAttribute("aria-pressed"), "false");
  await blocks.nth(2).click();
  await blocks.nth(3).click();

  const editor = articlePage.getByRole("dialog", { name: "编辑剪藏标签" });
  const choice = editor.getByRole("combobox", { name: "类型或段落" });
  const apply = editor.getByRole("button", { name: "应用", exact: true });
  const badge = label => articlePage.getByRole("button", { name: `编辑${label}`, exact: true });
  await badge("正文 A").nth(1).click();
  assert.equal(await choice.inputValue(), "paragraph-0");
  await articlePage.keyboard.press("Escape");
  assert.equal(await editor.isHidden(), true);
  assert.equal(await continuous.isVisible(), true);

  await badge("正文 A").nth(1).click();
  await choice.selectOption("paragraph-1");
  await apply.click();
  await badge("正文 B").nth(1).waitFor();
  await badge("正文 B").first().click();
  await choice.selectOption("body");
  await apply.click();
  await badge("正文 D").waitFor();
  await badge("正文 B").click();
  await choice.selectOption("paragraph-2");
  await apply.click();
  await badge("正文 B").nth(1).waitFor();

  await articlePage.setViewportSize({ width: 360, height: 700 });
  await badge("副标题").click();
  const editorBox = await editor.boundingBox();
  assert.ok(editorBox.x >= 0 && editorBox.x + editorBox.width <= 360);
  if (process.env.IELTS_SCREENSHOT_DIR) await articlePage.screenshot({ path: path.join(process.env.IELTS_SCREENSHOT_DIR, "ielts-clip-label-editor.png") });
  await choice.selectOption("title");
  await apply.click();
  await panel.locator("#finishClip").click();
  await panel.locator("#ieltsForm").waitFor();
  assert.equal(await panel.locator("#clipTitle").textContent(), subtitle);
  await panel.locator("#clipPreview summary").click();
  assert.equal(await panel.locator("#clipBlocks h3").textContent(), title);
  assert.deepEqual((await panel.locator("#clipBlocks p").allTextContents()).map(text => text.slice(4)), [
    paragraphs[0], `${paragraphs[1]} ${paragraphs[2]}`, paragraphs[3]
  ]);
  await articlePage.keyboard.press("Control");
  assert.equal(await continuous.isHidden(), true);
});

test("a 10,000-word clip reaches both generation modes and links to paragraph 300", async t => {
  const lastParagraph = "The garden committee reviewed the final report on Friday.";
  const fillerCount = 295;
  const fillerWords = 10_000 - countWords([...paragraphs, lastParagraph].join(" "));
  const filler = Array.from({ length: fillerCount }, (_, index) => {
    const words = Math.floor(fillerWords / fillerCount) + Number(index < fillerWords % fillerCount);
    return `Background section ${index + 1} ${"context ".repeat(words - 3)}`.trim();
  });
  const articleParagraphs = [...paragraphs, ...filler, lastParagraph];
  const directPractice = fixturePractice();
  Object.assign(directPractice.groups[0].items[3], {
    prompt: "The garden committee finished reviewing the report before the weekend.",
    answers: ["True"],
    evidence: [{ paragraph: 300, quote: lastParagraph }]
  });
  const { context, state, articlePage } = await fixture(t, { articleParagraphs, directPractice });
  const panel = await context.newPage();
  await panel.goto(fileUrl("sidepanel.html"));
  await panel.locator("#ieltsFeatureButton").click();
  await panel.locator("#minimaxApiKey").fill("fixture-key");
  await panel.locator("#extractArticle").click();
  await panel.locator("#finishClip").waitFor();
  const blocks = articlePage.locator("article > p:visible");
  await blocks.first().click();
  await blocks.evaluateAll(nodes => nodes.slice(1, -1).forEach(node => node.click()));
  await blocks.last().click();
  await panel.locator("#finishClip").click();
  await panel.locator("#ieltsForm").waitFor();
  assert.equal(await panel.locator("#articleCount").textContent(), "10000 词 · 300 段");
  assert.equal(await panel.locator("#clipBlocks").isHidden(), true);

  await panel.locator("#generateIelts").click();
  await panel.locator("#ieltsPlan").waitFor();
  await panel.locator("#ieltsDirectMode").click();
  await panel.locator("#generateIelts").click();
  await panel.locator("#startIelts").waitFor();
  assert.equal(state.chats.length, 2);
  for (const request of state.chats) {
    assert.deepEqual(request.paragraphs.map(block => block.text), articleParagraphs);
    assert.equal(request.paragraphs.at(-1).paragraph, 300);
  }

  await panel.locator("#startIelts").click();
  const practice = panel.frameLocator("#ieltsPracticeFrame");
  await practice.locator("#submitPractice").click();
  await practice.getByRole("button", { name: "Submit answers", exact: true }).click();
  await practice.locator("#question-4").getByRole("button", { name: "Locate paragraph KN" }).click();
  const highlighted = articlePage.locator(".marker.emphasized span");
  await highlighted.waitFor();
  assert.equal(await highlighted.textContent(), "KN");
});

test("direct and custom practice support 10 questions and default to no time limit", async t => {
  const directPractice = fixturePractice();
  directPractice.groups[0].items.pop();
  directPractice.groups[2].items.pop();
  const { context, state } = await fixture(t, { directPractice });
  const panel = await context.newPage();
  await panel.goto(fileUrl("sidepanel.html"));
  await panel.locator("#ieltsFeatureButton").click();
  await panel.locator("#minimaxApiKey").fill("fixture-key");
  await usePastedPassage(panel);
  assert.equal(await panel.locator("#ieltsDuration").inputValue(), "0");
  assert.equal(await panel.locator("#ieltsQuestionCount").inputValue(), "12");
  await panel.locator("#ieltsQuestionCount").selectOption("10");

  await panel.locator("#ieltsDirectMode").click();
  await panel.locator("#generateIelts").click();
  await panel.locator("#startIelts").waitFor();
  assert.equal(state.chats.at(-1).questionCount, 10);
  await panel.clock.install();
  await panel.locator("#startIelts").click();
  const practice = panel.frameLocator("#ieltsPracticeFrame");
  await practice.locator("#practiceApp").waitFor();
  assert.equal(await practice.locator("#questionNavigation button").count(), 10);
  await panel.clock.fastForward("20:00");
  assert.equal(await practice.locator("#clockLabel").textContent(), "Time spent");
  assert.match(await practice.locator("#examTimer").textContent(), /^20:/);
  assert.equal(await practice.locator("#resultsSummary").isHidden(), true);

  await panel.locator("#closeIeltsPractice").click();
  await panel.locator("#ieltsCustomMode").click();
  await panel.locator("#generateIelts").click();
  const groups = panel.locator(".ielts-plan-row");
  await groups.first().waitFor();
  assert.equal(state.chats.at(-1).questionCount, 10);
  for (const group of await groups.all()) {
    await group.locator(".ielts-group-generate").click();
    await group.locator(".ielts-review-toggle").click();
    await group.locator(".ielts-group-approve").click();
  }
  await panel.locator("#startIelts").click();
  await practice.locator("#practiceApp").waitFor();
  assert.equal(await practice.locator("#questionNavigation button").count(), 10);
  assert.equal(await practice.locator("#clockLabel").textContent(), "Time spent");
});

test("multi-select derives each limit from MiniMax's answers and submits at the deadline", async t => {
  const { context, state } = await fixture(t);
  const panel = await context.newPage();
  await panel.goto(fileUrl("sidepanel.html"));
  await panel.getByRole("button", { name: "IELTS化出题" }).click();
  await panel.locator("#minimaxApiKey").fill("fixture-key");
  await usePastedPassage(panel);
  await panel.locator("#ieltsQuestionCount").selectOption("8");
  await panel.locator("#ieltsDuration").selectOption("12");
  await panel.getByRole("button", { name: "直接生成", exact: true }).click();
  await panel.locator("#generateIelts").click();
  await panel.clock.install();
  await panel.locator("#startIelts").click();
  const page = panel.frameLocator("#ieltsPracticeFrame");
  await page.locator("#practiceApp").waitFor();
  assert.equal(state.chats.length, 1);
  if (process.env.IELTS_SCREENSHOT_DIR) await panel.screenshot({ path: path.join(process.env.IELTS_SCREENSHOT_DIR, "ielts-multiple.png") });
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
  assert.equal(await page.locator("body").evaluate(() => document.documentElement.scrollWidth > innerWidth), false);
  await panel.clock.fastForward("12:01");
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
  await usePastedPassage(panel);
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

test("custom generation runs groups in parallel, folds each result, and retries failed groups independently", async t => {
  const { context, state } = await fixture(t);
  const panel = await context.newPage();
  await panel.goto(fileUrl("sidepanel.html"));
  await panel.getByRole("button", { name: "IELTS化出题" }).click();
  await panel.locator("#minimaxApiKey").fill("fixture-key");
  await usePastedPassage(panel);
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
  const headings = rows.nth(1);
  const gaps = rows.nth(2);
  const releaseFacts = state.holdGroup("facts");
  const releaseHeadings = state.holdGroup("headings");
  state.invalidGroup = "headings";
  await first.getByRole("button", { name: "生成 事实判断", exact: true }).click();
  const factsBusy = first.getByRole("button", { name: "生成中… 事实判断", exact: true });
  assert.equal(await factsBusy.isDisabled(), true);
  assert.equal(await panel.locator("#generateIelts").isDisabled(), true);
  await headings.getByRole("button", { name: "生成 段落标题匹配", exact: true }).click();
  await gaps.getByRole("button", { name: "生成 句子填空", exact: true }).click();
  const gapsReview = gaps.getByRole("button", { name: "审核题目和答案", exact: true });
  await gapsReview.waitFor();
  assert.equal(await gapsReview.getAttribute("aria-expanded"), "false");
  assert.equal(await gaps.locator(".ielts-review-question:visible").count(), 0);
  assert.equal(await factsBusy.isDisabled(), true);
  assert.equal(await headings.getByRole("button", { name: "生成中… 段落标题匹配", exact: true }).isDisabled(), true);
  assert.deepEqual(new Set(state.chats.slice(1).map(chat => chat.type)), new Set(["facts", "headings", "sentence"]));
  await gapsReview.click();
  await gaps.getByRole("button", { name: "确认通过", exact: true }).click();

  releaseFacts();
  const reviewToggle = first.getByRole("button", { name: "审核题目和答案", exact: true });
  const approve = first.getByRole("button", { name: "确认通过", exact: true });
  await reviewToggle.waitFor();
  assert.equal(await reviewToggle.getAttribute("aria-expanded"), "false");
  assert.equal(await first.locator(".ielts-review-question:visible").count(), 0);
  assert.equal(await panel.locator("#generateIelts").isDisabled(), true);
  const screenshotDir = process.env.IELTS_SCREENSHOT_DIR;
  if (screenshotDir) await panel.screenshot({ path: path.join(screenshotDir, "ielts-custom-collapsed.png"), fullPage: true });
  await reviewToggle.click();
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
  await reviewToggle.focus();
  releaseHeadings();
  await headings.getByRole("button", { name: "重试生成 段落标题匹配", exact: true }).waitFor();
  assert.match(await headings.locator(".ielts-group-status").textContent(), /引用无法/);
  assert.equal(await reviewToggle.getAttribute("aria-expanded"), "true");
  assert.equal(await reviewToggle.evaluate(node => node === document.activeElement), true);
  await approve.click();
  assert.match(await first.locator(".ielts-group-status").textContent(), /✓ 审核通过/);

  await panel.getByRole("button", { name: "直接生成", exact: true }).click();
  assert.equal(await plan.isHidden(), true);
  assert.equal(await panel.locator("#generateIelts").textContent(), "生成题目");
  await panel.getByRole("button", { name: "自定义生成", exact: true }).click();
  assert.match(await plan.getByRole("heading", { level: 2 }).textContent(), /2\/3/);
  assert.equal(await panel.locator("#startIelts").isHidden(), true);

  state.invalidGroup = null;
  await headings.getByRole("button", { name: "重试生成 段落标题匹配", exact: true }).click();
  await headings.getByRole("button", { name: "审核题目和答案", exact: true }).click();
  assert.equal(await panel.locator("#startIelts").isHidden(), true);
  await headings.getByRole("button", { name: "确认通过", exact: true }).click();
  assert.equal(await plan.getByRole("heading", { level: 2 }).textContent(), "题型列表 · 3/3 组通过");
  assert.equal(state.chats.length, 5);
  assert.equal(state.chats.at(-1).type, "headings");
  assert.ok(state.chats.at(-1).previousPrompts.some(prompt => prompt.startsWith("The beds")));
  assert.equal(await panel.evaluate(() => document.documentElement.scrollWidth > innerWidth), false);
  if (process.env.IELTS_SCREENSHOT_DIR) await panel.screenshot({ path: path.join(process.env.IELTS_SCREENSHOT_DIR, "ielts-custom-ready.png"), fullPage: true });

  await panel.locator("#startIelts").click();
  const practice = panel.frameLocator("#ieltsPracticeFrame");
  await practice.locator("#practiceApp").waitFor();
  assert.equal(await practice.locator("#questionNavigation button").count(), 12);
  assert.deepEqual(await practice.locator("#questionGroups h3").allTextContents(), ["Questions 1–4", "Questions 5–8", "Questions 9–12"]);
  assert.match(await practice.locator("#question-5").textContent(), /Paragraph A/);
  assert.equal(await practice.locator(".question-result:visible").count(), 0);
  await panel.locator("#closeIeltsPractice").click();
  await panel.locator("#ieltsQuestionCount").selectOption("8");
  assert.equal(await plan.isHidden(), true);
  assert.equal(await panel.locator("#startIelts").isHidden(), true);
});

test("a group finishing later rejects a prompt already generated by a parallel group", async t => {
  const { context, state } = await fixture(t);
  const panel = await context.newPage();
  await panel.goto(fileUrl("sidepanel.html"));
  await panel.locator("#ieltsFeatureButton").click();
  await panel.locator("#minimaxApiKey").fill("fixture-key");
  await usePastedPassage(panel);
  await panel.locator("#generateIelts").click();
  const facts = panel.locator("#ielts-plan-facts");
  const headings = panel.locator("#ielts-plan-headings");
  const releaseFacts = state.holdGroup("facts");
  state.factsPrompt = "Paragraph A";
  await facts.getByRole("button", { name: "生成 事实判断", exact: true }).click();
  await headings.getByRole("button", { name: "生成 段落标题匹配", exact: true }).click();
  await headings.getByRole("button", { name: "审核题目和答案", exact: true }).waitFor();
  assert.deepEqual(state.chats.find(chat => chat.type === "facts").previousPrompts, []);
  releaseFacts();
  const retry = facts.getByRole("button", { name: "重试生成 事实判断", exact: true });
  await retry.waitFor();
  assert.match(await facts.locator(".ielts-group-status").textContent(), /题干.*重复/);

  state.factsPrompt = null;
  await retry.click();
  const review = facts.getByRole("button", { name: "审核题目和答案", exact: true });
  await review.click();
  assert.ok(state.chats.at(-1).previousPrompts.includes("Paragraph A"));
  await facts.getByRole("button", { name: "重新生成 事实判断", exact: true }).click();
  await facts.getByRole("button", { name: "重新生成 事实判断", exact: true }).waitFor();
  assert.equal(await review.getAttribute("aria-expanded"), "false");
  assert.equal(await facts.locator(".ielts-review-question:visible").count(), 0);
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
