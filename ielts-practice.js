const { HANDOFF_PREFIX, TEXT_TYPES, paragraphLabel, gradeAnswer, answerFitsLimit } = globalThis.IeltsCore;
const get = id => document.getElementById(id);

openPractice().catch(() => {
  get("practiceError").textContent = "This practice could not be opened. Open IELTS化出题 in the extension and start it again.";
});

async function openPractice() {
  const id = new URLSearchParams(location.search).get("id");
  if (!/^[a-f0-9-]{36}$/.test(id ?? "")) throw new Error("Missing practice ID");
  const key = HANDOFF_PREFIX + id;
  const saved = sessionStorage.getItem(key);
  if (saved) {
    runPractice(JSON.parse(saved), key);
    return;
  }
  const practice = (await chrome.storage.session.get(key))[key];
  if (!practice) throw new Error("Missing practice data");
  const attempt = {
    practice, startedAt: Date.now(), answers: {}, flagged: {}, highlights: [], finishedAt: null
  };
  sessionStorage.setItem(key, JSON.stringify(attempt));
  await chrome.storage.session.remove(key).catch(() => {});
  runPractice(attempt, key);
}

function element(tag, className, content) {
  const node = document.createElement(tag);
  if (className) node.className = className;
  if (content !== undefined) node.textContent = content;
  return node;
}

function runPractice(attempt, storageKey) {
  const { practice, startedAt, answers, flagged } = attempt;
  const { title, paragraphs, groups, duration, questionCount } = practice;
  const deadline = duration ? startedAt + duration * 60_000 : null;
  const questions = new Map();
  const passageRows = [];
  const annotationBlocks = new Map();
  const passageScroll = get("passageScroll");
  const questionScroll = get("questionScroll");
  const questionGroups = get("questionGroups");
  const navigation = get("questionNavigation");
  const nextUnanswered = get("nextUnanswered");
  const submitButton = get("submitPractice");
  const dialog = get("submitDialog");
  let current = 1;
  let timerId;

  function save() {
    sessionStorage.setItem(storageKey, JSON.stringify(attempt));
  }

  function registerText(node, id, label, pane = questionScroll) {
    annotationBlocks.set(id, { node, text: node.textContent, label, pane });
    return node;
  }

  get("passageTitle").textContent = title;
  get("questionCountLabel").textContent = `${questionCount} items`;
  for (const [index, text] of paragraphs.entries()) {
    const row = element("section", "passage-row");
    row.id = `paragraph-${index + 1}`;
    const label = element("span", "paragraph-letter", paragraphLabel(index));
    label.setAttribute("aria-hidden", "true");
    const paragraph = element("p", "", text);
    row.setAttribute("aria-label", `Paragraph ${paragraphLabel(index)}`);
    row.append(label, registerText(paragraph, row.id, `paragraph ${paragraphLabel(index)}`, passageScroll));
    get("passageParagraphs").append(row);
    passageRows.push({ row, paragraph });
  }
  for (const group of groups) renderQuestionGroup(group);
  const revealEvidence = initializePracticeAnnotations(attempt, passageRows, annotationBlocks, save);
  updateProgress();
  get("practiceError").hidden = true;
  get("practiceApp").hidden = false;
  initializePaneResize(attempt, save);

  submitButton.addEventListener("click", () => {
    const remaining = questionCount - answeredCount();
    get("submitSummary").textContent = remaining
      ? `${remaining} of ${questionCount} items are still unanswered.`
      : `All ${questionCount} items have an answer.`;
    dialog.returnValue = "";
    dialog.showModal();
  });
  dialog.addEventListener("close", () => {
    if (dialog.returnValue === "submit") finish(false);
  });
  nextUnanswered.addEventListener("click", () => {
    const ids = Array.from(questions.keys());
    const order = [...ids.slice(current), ...ids.slice(0, current)];
    const next = order.find(id => !isAnswered(questions.get(id)));
    if (next) jumpToQuestion(next);
  });
  if (attempt.finishedAt) {
    renderResults();
  } else {
    timerId = setInterval(updateClock, 500);
    updateClock();
  }

  function renderQuestionGroup(group) {
    const first = group.items[0].id;
    const last = group.items.at(-1).id;
    const section = element("section", `question-group group-${group.type}`);
    const heading = element("h3", "", `Questions ${first}–${last}`);
    heading.id = `group-${first}`;
    section.setAttribute("aria-labelledby", heading.id);
    const groupLabel = `questions ${first}–${last}`;
    section.append(
      registerText(heading, `group-${first}-heading`, groupLabel),
      registerText(element("h4", "question-type", group.title), `group-${first}-type`, groupLabel)
    );
    const instructions = groupInstructions(group);
    if (instructions) {
      section.append(registerText(element("p", "question-instructions", instructions), `group-${first}-instructions`, groupLabel));
    }
    if (group.type === "headings") {
      const bank = element("ul", "headings-bank");
      for (const { id, label } of group.options) {
        const entry = element("li");
        entry.append(element("strong", "", id), registerText(element("span", "", label), `group-${first}-heading-${id}`, groupLabel));
        bank.append(entry);
      }
      section.append(bank);
    }
    for (const item of group.items) section.append(renderQuestion(group, item));
    questionGroups.append(section);
  }

  function renderQuestion(group, item) {
    const { id } = item;
    const card = element("section", "question-card");
    card.id = `question-${id}`;
    const questionHeader = element("div", "question-header");
    const heading = element("h5", "", `Question ${id}`);
    heading.id = `question-heading-${id}`;
    heading.tabIndex = -1;
    card.setAttribute("aria-labelledby", heading.id);
    const flag = element("button", "button button-flag", "Flag for review");
    flag.type = "button";
    flag.setAttribute("aria-label", `Flag question ${id} for review`);
    flag.setAttribute("aria-pressed", String(Boolean(flagged[id])));
    flag.addEventListener("click", () => {
      flagged[id] = !flagged[id];
      flag.setAttribute("aria-pressed", String(flagged[id]));
      current = id;
      save();
      updateProgress();
    });
    questionHeader.append(registerText(heading, heading.id, `question ${id}`), flag);
    card.append(questionHeader);
    const controls = renderAnswerControls(group, item, card);
    const result = element("div", "question-result");
    result.hidden = true;
    card.append(result);

    const nav = element("button", "question-number", String(id));
    nav.type = "button";
    nav.addEventListener("click", () => jumpToQuestion(id));
    navigation.append(nav);
    questions.set(id, { group, item, heading, nav, result, controls, flag });
    return card;
  }

  function renderAnswerControls(group, item, card) {
    const { id, prompt } = item;
    const contextLabel = `question ${id}`;
    const promptId = `question-prompt-${id}`;
    const promptNode = element("p", "question-prompt", prompt);
    promptNode.id = promptId;
    card.append(promptNode);
    if (!["sentence", "summary"].includes(group.type)) registerText(promptNode, promptId, contextLabel);
    if (TEXT_TYPES.includes(group.type)) {
      const input = element("input", "text-answer");
      input.type = "text";
      input.autocomplete = "off";
      input.spellcheck = false;
      input.maxLength = 120;
      input.value = answers[id] ?? "";
      input.setAttribute("aria-label", `Answer for question ${id}`);
      input.addEventListener("input", () => recordAnswer(id, input.value));
      if (group.type === "short") {
        card.append(input);
      } else {
        const [before, after] = prompt.split("[[blank]]");
        promptNode.replaceChildren(
          registerText(element("span", "", before), promptId + "-before", contextLabel),
          input,
          registerText(element("span", "", after), promptId + "-after", contextLabel)
        );
      }
      return [input];
    }
    const options = item.options ?? group.options;
    if (["headings", "information"].includes(group.type)) {
      const select = element("select", "match-answer");
      select.setAttribute("aria-labelledby", promptId);
      const empty = element("option", "", "Choose an option");
      empty.value = "";
      select.append(empty);
      for (const option of options) {
        const label = group.type === "headings" ? `${option.id}. ${option.label}` : option.label;
        const choice = element("option", "", label);
        choice.value = option.id;
        select.append(choice);
      }
      select.value = answers[id] ?? "";
      select.addEventListener("change", () => recordAnswer(id, select.value));
      card.append(select);
      return [select];
    }
    const list = element("div", "answer-options");
    const multiple = group.type === "multiple";
    list.setAttribute("role", multiple ? "group" : "radiogroup");
    list.setAttribute("aria-labelledby", promptId);
    if (multiple) {
      const instructions = element("p", "question-instructions", `Choose ${item.answers.length} answers.`);
      instructions.id = `selection-instructions-${id}`;
      list.setAttribute("aria-describedby", instructions.id);
      card.append(registerText(instructions, instructions.id, contextLabel));
    }
    const controls = options.map(option => {
      const row = element("div", "answer-option");
      const input = element("input");
      const text = item.options ? `${option.id}. ${option.label}` : option.label;
      input.type = multiple ? "checkbox" : "radio";
      input.name = `answer-${id}`;
      input.value = option.id;
      input.setAttribute("aria-label", text);
      input.checked = multiple ? (answers[id] ?? []).includes(option.id) : answers[id] === option.id;
      input.addEventListener("change", () => {
        if (!multiple) {
          recordAnswer(id, input.value);
          return;
        }
        const chosen = controls.filter(control => control.checked).map(control => control.value);
        recordAnswer(id, chosen);
        limitSelections();
      });
      const optionText = registerText(element("span", "", text), `question-${id}-option-${option.id}`, contextLabel);
      row.append(input, optionText);
      row.addEventListener("click", event => {
        if (input.disabled || event.target.closest("input, .user-mark, .note-indicator")) return;
        const selection = window.getSelection();
        if (selection && !selection.isCollapsed && selection.rangeCount && selection.getRangeAt(0).intersectsNode(optionText)) return;
        input.click();
      });
      list.append(row);
      return input;
    });
    function limitSelections() {
      if (!multiple || attempt.finishedAt) return;
      const full = (answers[id]?.length ?? 0) >= item.answers.length;
      for (const control of controls) control.disabled = full && !control.checked;
    }
    limitSelections();
    card.append(list);
    return controls;
  }

  function groupInstructions(group) {
    switch (group.type) {
      case "choice": return "Choose one answer for each question.";
      case "multiple": return "";
      case "facts": return "Choose True if the statement agrees with the passage, False if it contradicts the passage, or Not Given if the passage does not say.";
      case "views": return "Choose Yes if the statement agrees with the writer’s view, No if it contradicts the writer’s view, or Not Given if the view is not stated.";
      case "information": return "Choose the paragraph containing each detail. You may use a paragraph more than once.";
      case "headings": return "Choose the best heading for each paragraph. Use each heading at most once.";
      default: {
        const words = ["", "ONE WORD", "TWO WORDS", "THREE WORDS", "FOUR WORDS"];
        const number = group.allowNumber ? " AND/OR A NUMBER" : "";
        return `Use NO MORE THAN ${words[group.wordLimit]}${number} from the passage for each answer.`;
      }
    }
  }

  function recordAnswer(id, value) {
    if (attempt.finishedAt) return;
    if (deadline && Date.now() >= deadline) {
      finish(true);
      return;
    }
    current = id;
    answers[id] = value;
    save();
    updateProgress();
  }

  function isAnswered({ group, item }) {
    const value = answers[item.id];
    return group.type === "multiple" ? value?.length === item.answers.length : Boolean(value?.trim());
  }

  function answeredCount() {
    return Array.from(questions.values()).filter(isAnswered).length;
  }

  function updateProgress() {
    const count = answeredCount();
    get("attemptProgress").textContent = attempt.finishedAt
      ? `Reviewing ${questionCount} items`
      : `${count} of ${questionCount} answered`;
    nextUnanswered.disabled = count === questionCount;
    for (const [id, { group, item, nav }] of questions) {
      const filled = isAnswered({ group, item });
      const review = attempt.finishedAt ? gradeAnswer(group, item, answers[id]) : null;
      const state = review === null ? (filled ? "answered" : "unanswered") : (review ? "correct" : "incorrect");
      nav.dataset.state = state;
      nav.dataset.flagged = String(Boolean(flagged[id]) && !attempt.finishedAt);
      nav.setAttribute("aria-current", id === current ? "true" : "false");
      nav.setAttribute("aria-label", `Question ${id}, ${state}${flagged[id] && !attempt.finishedAt ? ", flagged" : ""}`);
    }
  }

  function jumpToQuestion(id) {
    current = id;
    const { heading } = questions.get(id);
    heading.focus({ preventScroll: true });
    heading.closest(".question-card").scrollIntoView({ block: "start" });
    updateProgress();
  }

  function updateClock() {
    const now = Date.now();
    if (deadline && now >= deadline) {
      finish(true);
      return;
    }
    get("clockLabel").textContent = deadline ? "Time left" : "Time spent";
    get("examTimer").textContent = formatTime(deadline ? deadline - now : now - startedAt, Boolean(deadline));
    get("examTimer").classList.toggle("timer-low", Boolean(deadline && deadline - now <= 120_000));
  }

  function finish(expired) {
    if (attempt.finishedAt) return;
    const now = Date.now();
    attempt.expired = Boolean(deadline && (expired || now >= deadline));
    attempt.finishedAt = attempt.expired ? deadline : now;
    save();
    renderResults();
    get("resultsHeading").focus({ preventScroll: true });
  }

  function renderResults() {
    clearInterval(timerId);
    if (dialog.open) dialog.close();
    submitButton.hidden = true;
    nextUnanswered.hidden = true;
    let score = 0;
    for (const [id, question] of questions) {
      const { group, item, controls, flag, result } = question;
      for (const control of controls) {
        // A clock tick may finish the attempt before a change event is recorded.
        if (control.type === "radio" || control.type === "checkbox") {
          control.checked = Array.isArray(answers[id]) ? answers[id].includes(control.value) : answers[id] === control.value;
        } else {
          control.value = answers[id] ?? "";
        }
        control.disabled = true;
      }
      flag.hidden = true;
      const correct = gradeAnswer(group, item, answers[id]);
      score += Number(correct);
      result.classList.toggle("is-correct", correct);
      result.hidden = false;
      const expected = describeAnswer(group, item, item.answers);
      const given = describeAnswer(group, item, answers[id]);
      result.append(element("strong", "", correct ? "Correct" : given ? "Incorrect" : "Unanswered"));
      result.append(element("p", "", `Your answer: ${given || "—"}`), element("p", "", `Answer: ${expected}`));
      if (TEXT_TYPES.includes(group.type) && given && !answerFitsLimit(given, group)) {
        result.append(element("p", "", "The response exceeds the word or number limit."));
      }
      const explanation = element("p", "answer-explanation", item.explanation);
      explanation.lang = "zh-CN";
      result.append(explanation);
      for (const entry of item.evidence) {
        const label = paragraphLabel(entry.paragraph - 1);
        const evidence = element("div", "evidence");
        const jump = element("button", "button evidence-link", `Locate paragraph ${label}`);
        jump.type = "button";
        jump.addEventListener("click", () => revealEvidence(entry));
        evidence.append(jump, element("blockquote", "", entry.quote));
        result.append(evidence);
      }
    }
    const elapsed = formatTime(attempt.finishedAt - startedAt);
    const percent = Math.round(score * 100 / questionCount);
    get("resultsScore").textContent = `${score} / ${questionCount} correct · ${percent}% · ${elapsed} spent${attempt.expired ? " · Time limit reached" : ""}`;
    get("resultsSummary").hidden = false;
    get("clockLabel").textContent = "Time spent";
    get("examTimer").textContent = elapsed;
    get("examTimer").classList.remove("timer-low");
    updateProgress();
  }

  function describeAnswer(group, item, value) {
    if (!value) return "";
    const choices = item.options ?? group.options ?? [];
    const values = Array.isArray(value) ? value : [value];
    return values.map(answer => choices.find(choice => choice.id === answer)?.label ?? answer).join(" / ");
  }

}

function initializePaneResize(attempt, save) {
  const workspace = get("examWorkspace");
  const divider = get("paneDivider");
  let preferred = Number.isFinite(attempt.passageShare) ? attempt.passageShare : 52;
  let current = preferred;
  let drag = null;

  function limits() {
    if (!divider.offsetWidth) return null;
    const minimum = Math.max(30, Math.ceil((260 + divider.offsetWidth / 2) / workspace.clientWidth * 100));
    return { minimum, maximum: 100 - minimum };
  }

  function display(value, { minimum, maximum }) {
    current = Math.min(maximum, Math.max(minimum, value));
    const percent = Math.round(current);
    workspace.style.setProperty("--passage-share", current + "%");
    divider.setAttribute("aria-valuemin", String(minimum));
    divider.setAttribute("aria-valuemax", String(maximum));
    divider.setAttribute("aria-valuenow", String(percent));
    divider.setAttribute("aria-valuetext", `Reading passage ${percent}%, questions ${100 - percent}%`);
  }

  function persist() {
    if (attempt.passageShare === preferred) return;
    attempt.passageShare = preferred;
    save();
  }

  function finishDrag(pointerId) {
    if (drag?.pointerId !== pointerId) return;
    const start = drag.start;
    drag = null;
    workspace.classList.remove("is-resizing");
    if (divider.hasPointerCapture(pointerId)) divider.releasePointerCapture(pointerId);
    if (preferred !== start) persist();
  }

  function fitWorkspace() {
    const bounds = limits();
    if (bounds) display(preferred, bounds);
    else if (drag) finishDrag(drag.pointerId);
  }

  divider.addEventListener("pointerdown", event => {
    if (event.button !== 0 || drag || !limits()) return;
    event.preventDefault();
    divider.focus({ preventScroll: true });
    divider.setPointerCapture(event.pointerId);
    const rect = divider.getBoundingClientRect();
    drag = { pointerId: event.pointerId, offset: event.clientX - rect.left - rect.width / 2, start: preferred };
    workspace.classList.add("is-resizing");
  });
  divider.addEventListener("pointermove", event => {
    const bounds = limits();
    if (!bounds || drag?.pointerId !== event.pointerId) return;
    const rect = workspace.getBoundingClientRect();
    display((event.clientX - rect.left - drag.offset) / rect.width * 100, bounds);
    preferred = current;
  });
  for (const name of ["pointerup", "pointercancel", "lostpointercapture"]) {
    divider.addEventListener(name, event => finishDrag(event.pointerId));
  }
  divider.addEventListener("keydown", event => {
    const bounds = limits();
    if (!bounds || drag) return;
    const positions = {
      ArrowLeft: current - 3, ArrowRight: current + 3, Home: bounds.minimum, End: bounds.maximum
    };
    if (!Object.hasOwn(positions, event.key)) return;
    event.preventDefault();
    display(positions[event.key], bounds);
    preferred = current;
    persist();
  });

  fitWorkspace();
  new ResizeObserver(fitWorkspace).observe(workspace);
}

function formatTime(milliseconds, roundUp = false) {
  const seconds = Math.max(0, roundUp ? Math.ceil(milliseconds / 1000) : Math.floor(milliseconds / 1000));
  return `${String(Math.floor(seconds / 60)).padStart(2, "0")}:${String(seconds % 60).padStart(2, "0")}`;
}
