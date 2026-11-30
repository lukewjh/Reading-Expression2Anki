const ANKI_CONNECT_URL = "http://127.0.0.1:8765";
const MINIMAX_TTS_URL = "https://api.minimaxi.com/v1/t2a_v2";
const MINIMAX_CHAT_URL = "https://api.minimaxi.com/v1/chat/completions";
const MINIMAX_ANALYSIS_MODEL = "MiniMax-M2.7";
const DEFAULT_MODEL_NAME = "Reading Expression";
const DEFAULT_AUDIO_SETTINGS = {
  audioEnabled: false,
  audioModel: "speech-2.8-hd",
  audioVoice: "English_Graceful_Lady",
  audioSpeed: 0.9,
  rememberApiKey: false
};
const REQUIRED_FIELDS = [
  "expression",
  "expression_type",
  "part_of_speech",
  "sentence",
  "sentence_audio",
  "meaning_en",
  "meaning_zh",
  "ielts_structure",
  "grammar_note_en"
];

const {
  normalizeExpression,
  inferExpressionType,
  parseMiniMaxContextAnalysisResponse,
  escapeAnkiSearchValue,
  hexToBytes,
  bytesToBase64,
  describeAnkiSyncError
} = globalThis.AnkiCaptureUtils;

const elements = {
  form: document.querySelector("#noteForm"),
  connectionBanner: document.querySelector("#connectionBanner"),
  refreshAnki: document.querySelector("#refreshAnki"),
  toggleConfig: document.querySelector("#toggleConfig"),
  configContent: document.querySelector("#configContent"),
  deckName: document.querySelector("#deckName"),
  modelName: document.querySelector("#modelName"),
  fieldWarning: document.querySelector("#fieldWarning"),
  syncAfterAdd: document.querySelector("#syncAfterAdd"),
  expression: document.querySelector("#expression"),
  sentence: document.querySelector("#sentence"),
  partOfSpeech: document.querySelector("#partOfSpeech"),
  analyzeContext: document.querySelector("#analyzeContext"),
  analysisStatus: document.querySelector("#analysisStatus"),
  analysisTimer: document.querySelector("#analysisTimer"),
  analysisTimerValue: document.querySelector("#analysisTimerValue"),
  analysisPending: document.querySelector("#analysisPending"),
  analysisResults: document.querySelector("#analysisResults"),
  meaningEn: document.querySelector("#meaningEn"),
  meaningZh: document.querySelector("#meaningZh"),
  ieltsStructure: document.querySelector("#ieltsStructure"),
  grammarNoteEn: document.querySelector("#grammarNoteEn"),
  audioEnabled: document.querySelector("#audioEnabled"),
  audioControls: document.querySelector("#audioControls"),
  minimaxApiKey: document.querySelector("#minimaxApiKey"),
  toggleApiKey: document.querySelector("#toggleApiKey"),
  rememberApiKey: document.querySelector("#rememberApiKey"),
  saveMinimaxSettings: document.querySelector("#saveMinimaxSettings"),
  minimaxStatus: document.querySelector("#minimaxStatus"),
  audioModel: document.querySelector("#audioModel"),
  audioVoice: document.querySelector("#audioVoice"),
  audioSpeed: document.querySelector("#audioSpeed"),
  audioSpeedValue: document.querySelector("#audioSpeedValue"),
  saveAudioSettings: document.querySelector("#saveAudioSettings"),
  generateAudioPreview: document.querySelector("#generateAudioPreview"),
  audioPreview: document.querySelector("#audioPreview"),
  audioStatus: document.querySelector("#audioStatus"),
  submitNote: document.querySelector("#submitNote"),
  submitStatus: document.querySelector("#submitStatus"),
  retrySync: document.querySelector("#retrySync"),
  duplicateDialog: document.querySelector("#duplicateDialog"),
  duplicateTitle: document.querySelector("#duplicateTitle"),
  duplicateList: document.querySelector("#duplicateList"),
  forceAdd: document.querySelector("#forceAdd")
};

let pendingNote = null;
let ankiReady = false;
let analysisRequestId = 0;
let analysisTimerIntervalId = null;
let analysisTimerStartedAt = 0;
let generatedAudio = null;

initialize();

async function initialize() {
  bindEvents();
  initializeIeltsPanel();
  setAnalysisResultsVisible(false);
  await loadAudioSettings();
  initializeBatchMode();
  await Promise.all([loadPendingCapture(), connectToAnki()]);
  applyInitialConfigVisibility();
}

function bindEvents() {
  elements.refreshAnki.addEventListener("click", connectToAnki);
  elements.toggleConfig.addEventListener("click", toggleConfigVisibility);
  elements.analyzeContext.addEventListener("click", analyzeContext);
  elements.expression.addEventListener("input", () => {
    setExpressionType(inferExpressionType(elements.expression.value));
    markAnalysisStale();
  });
  elements.sentence.addEventListener("input", () => {
    invalidateGeneratedAudio();
    markAnalysisStale();
  });
  elements.modelName.addEventListener("change", async () => {
    await chrome.storage.local.set({ modelName: elements.modelName.value });
    await validateSelectedModel();
  });
  elements.deckName.addEventListener("change", () => {
    chrome.storage.local.set({ deckName: elements.deckName.value });
  });
  elements.syncAfterAdd.addEventListener("change", () => {
    chrome.storage.local.set({ syncAfterAdd: elements.syncAfterAdd.checked });
  });
  elements.form.addEventListener("submit", handleSubmit);
  elements.audioEnabled.addEventListener("change", async () => {
    updateAudioControlsVisibility();
    invalidateGeneratedAudio();
    await chrome.storage.local.set({ audioEnabled: elements.audioEnabled.checked });
  });
  elements.toggleApiKey.addEventListener("click", toggleApiKeyVisibility);
  elements.minimaxApiKey.addEventListener("input", invalidateGeneratedAudio);
  elements.saveMinimaxSettings.addEventListener("click", saveMinimaxSettings);
  elements.rememberApiKey.addEventListener("change", async () => {
    if (!elements.rememberApiKey.checked) {
      await chrome.storage.local.remove("minimaxApiKey");
      setMinimaxStatus("Key 将仅保留到当前侧边栏关闭。", false);
    }
  });
  for (const control of [elements.audioModel, elements.audioVoice, elements.audioSpeed]) {
    control.addEventListener("input", () => {
      updateAudioSpeedLabel();
      invalidateGeneratedAudio();
    });
  }
  elements.saveAudioSettings.addEventListener("click", saveAudioSettings);
  elements.generateAudioPreview.addEventListener("click", async () => {
    try {
      await generateMiniMaxAudio(elements.sentence.value);
    } catch (error) {
      setAudioStatus(error.message, true);
    }
  });
  elements.forceAdd.addEventListener("click", async () => {
    elements.duplicateDialog.close();
    if (pendingNote) {
      await addNote(pendingNote, true);
    }
  });
  elements.retrySync.addEventListener("click", retryAnkiWebSync);

  chrome.runtime.onMessage.addListener((message) => {
    if (message?.type === "capture-updated" && message.capture) {
      applyCapture(message.capture);
    }
  });

  chrome.storage.onChanged.addListener((changes, areaName) => {
    if (areaName === "session" && changes.pendingCapture?.newValue) {
      applyCapture(changes.pendingCapture.newValue);
    }
  });
}

function toggleConfigVisibility() {
  setConfigExpanded(elements.configContent.hidden);
}

function setConfigExpanded(isExpanded) {
  elements.configContent.hidden = !isExpanded;
  elements.toggleConfig.textContent = isExpanded ? "收起" : "展开";
  elements.toggleConfig.setAttribute("aria-expanded", String(isExpanded));
}

function applyInitialConfigVisibility() {
  const isFullyConfigured =
    ankiReady &&
    Boolean(elements.deckName.value) &&
    Boolean(elements.modelName.value) &&
    elements.fieldWarning.hidden &&
    Boolean(elements.minimaxApiKey.value.trim());

  setConfigExpanded(!isFullyConfigured);
}

async function loadAudioSettings() {
  const stored = await chrome.storage.local.get([
    "audioEnabled",
    "audioModel",
    "audioVoice",
    "audioSpeed",
    "rememberApiKey",
    "minimaxApiKey",
    "syncAfterAdd"
  ]);

  elements.audioEnabled.checked = stored.audioEnabled ?? DEFAULT_AUDIO_SETTINGS.audioEnabled;
  elements.audioModel.value = stored.audioModel || DEFAULT_AUDIO_SETTINGS.audioModel;
  elements.audioVoice.value = stored.audioVoice || DEFAULT_AUDIO_SETTINGS.audioVoice;
  elements.audioSpeed.value = String(stored.audioSpeed ?? DEFAULT_AUDIO_SETTINGS.audioSpeed);
  elements.rememberApiKey.checked = stored.rememberApiKey ?? DEFAULT_AUDIO_SETTINGS.rememberApiKey;
  elements.minimaxApiKey.value = elements.rememberApiKey.checked
    ? stored.minimaxApiKey || ""
    : "";
  elements.syncAfterAdd.checked = stored.syncAfterAdd ?? true;

  updateAudioSpeedLabel();
  updateAudioControlsVisibility();
  setMinimaxStatus(
    elements.minimaxApiKey.value
      ? "已读取保存在本机的 Key，可以开始 AI 语境分析。"
      : "填写 Key 后，可分析 expression 在当前句子中的含义和结构。"
  );
}

async function saveAudioSettings() {
  const settings = {
    audioEnabled: elements.audioEnabled.checked,
    audioModel: elements.audioModel.value,
    audioVoice: elements.audioVoice.value,
    audioSpeed: Number(elements.audioSpeed.value),
    rememberApiKey: elements.rememberApiKey.checked
  };

  await chrome.storage.local.set(settings);
  const keySaved = await persistMinimaxKey();
  if (!keySaved) {
    setAudioStatus("请先填写 MiniMax API Key。", true);
    return;
  }

  setAudioStatus("音频设置已保存到本机。", false);
}

async function saveMinimaxSettings() {
  if (!(await persistMinimaxKey())) {
    setMinimaxStatus("请先填写 MiniMax API Key。", true);
    return;
  }

  setMinimaxStatus(
    elements.rememberApiKey.checked
      ? "Key 已保存到本机扩展存储。"
      : "Key 仅用于当前侧边栏，关闭后不会保留。"
  );

}

async function persistMinimaxKey() {
  const apiKey = elements.minimaxApiKey.value.trim();
  await chrome.storage.local.set({ rememberApiKey: elements.rememberApiKey.checked });

  if (elements.rememberApiKey.checked) {
    if (!apiKey) {
      return false;
    }
    await chrome.storage.local.set({ minimaxApiKey: apiKey });
  } else {
    await chrome.storage.local.remove("minimaxApiKey");
  }

  return Boolean(apiKey);
}

async function loadPendingCapture() {
  const stored = await chrome.storage.session.get("pendingCapture");
  if (stored.pendingCapture) {
    await applyCapture(stored.pendingCapture);
  }
}

async function applyCapture(capture) {
  if (document.getElementById("ankiFeature").hidden) {
    document.getElementById("ankiFeatureButton").click();
    document.getElementById("singleModeButton").click();
  }
  invalidateGeneratedAudio();
  stopAnalysisTimer();
  analysisRequestId += 1;
  elements.expression.value = capture.expression || "";
  elements.sentence.value = capture.sentence || "";
  clearAnalysisFields();
  setAnalysisResultsVisible(false);
  setSubmitStatus("");
  setExpressionType(inferExpressionType(capture.expression));
  setAnalysisStatus("确认 expression 和 sentence 后，点击“生成内容”。");
}

async function connectToAnki() {
  setConnectionState("pending", "正在连接 Anki…");
  ankiReady = false;

  try {
    const permission = await invokeAnki("requestPermission");
    if (permission?.permission !== "granted") {
      throw new Error("请在 Anki 弹窗中允许该扩展访问 AnkiConnect");
    }

    const [deckNames, modelNames, saved] = await Promise.all([
      invokeAnki("deckNames"),
      invokeAnki("modelNames"),
      chrome.storage.local.get(["deckName", "modelName"])
    ]);

    fillSelect(elements.deckName, deckNames, saved.deckName || deckNames[0]);
    const preferredModel = await findPreferredModel(modelNames, saved.modelName);
    fillSelect(elements.modelName, modelNames, preferredModel);

    await chrome.storage.local.set({
      deckName: elements.deckName.value,
      modelName: elements.modelName.value
    });

    await validateSelectedModel();
    ankiReady = true;
    setConnectionState("success", `Anki 已连接 · ${deckNames.length} 个卡组`);
  } catch (error) {
    setConnectionState("error", `Anki 连接失败：${error.message}`);
  }
}

async function findPreferredModel(modelNames, savedModelName) {
  if (savedModelName && modelNames.includes(savedModelName)) {
    return savedModelName;
  }

  const orderedNames = [...modelNames].sort((left, right) => {
    const score = (name) => {
      if (name === DEFAULT_MODEL_NAME) return 0;
      if (/reading[\s_-]*expression/i.test(name)) return 1;
      return 2;
    };
    return score(left) - score(right);
  });

  for (const modelName of orderedNames) {
    try {
      const fields = await invokeAnki("modelFieldNames", { modelName });
      if (REQUIRED_FIELDS.every((field) => fields.includes(field))) {
        return modelName;
      }
    } catch (error) {
      // Skip a model that cannot be inspected and keep looking.
    }
  }

  return modelNames[0] || "";
}

async function validateSelectedModel() {
  const modelName = elements.modelName.value;
  if (!modelName) {
    return false;
  }

  const modelFields = await invokeAnki("modelFieldNames", { modelName });
  const missingFields = REQUIRED_FIELDS.filter((field) => !modelFields.includes(field));

  elements.fieldWarning.hidden = missingFields.length === 0;
  elements.fieldWarning.textContent = missingFields.length
    ? `该笔记类型缺少字段：${missingFields.join(", ")}`
    : "";

  return missingFields.length === 0;
}

function fillSelect(select, values, selectedValue) {
  select.replaceChildren();
  for (const value of values || []) {
    const option = document.createElement("option");
    option.value = value;
    option.textContent = value;
    option.selected = value === selectedValue;
    select.append(option);
  }
}

async function analyzeContext() {
  const expression = elements.expression.value.replace(/\s+/g, " ").trim();
  const sentence = elements.sentence.value.replace(/\s+/g, " ").trim();
  const apiKey = elements.minimaxApiKey.value.trim();

  if (!expression) {
    setAnalysisStatus("请先填写 expression。", true);
    return;
  }
  if (!sentence) {
    setAnalysisStatus("请先填写包含 expression 的完整句子。", true);
    return;
  }
  if (!apiKey) {
    setMinimaxStatus("请先填写 MiniMax API Key。", true);
    setAnalysisStatus("缺少 MiniMax API Key，暂时无法分析。", true);
    return;
  }

  const requestId = ++analysisRequestId;
  elements.analyzeContext.disabled = true;
  startAnalysisTimer();
  setAnalysisStatus("正在分析当前语境中的含义、IELTS 结构和语法…");

  try {
    const analysis = await requestContextAnalysis(expression, sentence, apiKey);
    if (requestId !== analysisRequestId) {
      return;
    }

    setExpressionType(analysis.expression_type);
    elements.partOfSpeech.value = analysis.part_of_speech;
    elements.meaningEn.value = analysis.meaning_en;
    elements.meaningZh.value = analysis.meaning_zh;
    elements.ieltsStructure.value = analysis.ielts_structure;
    elements.grammarNoteEn.value = analysis.grammar_note_en;
    setAnalysisResultsVisible(true);
    setAnalysisStatus(
      analysis.ielts_structure
        ? "分析完成，已找到值得记录的 IELTS 结构。请确认后添加到 Anki。"
        : "分析完成；本句没有需要特别记录的 IELTS 结构。请确认后添加到 Anki。"
    );
  } catch (error) {
    if (requestId === analysisRequestId) {
      setAnalysisStatus(`分析失败：${error.message}。现有表单内容已保留，可以重试。`, true);
    }
  } finally {
    if (requestId === analysisRequestId) {
      stopAnalysisTimer();
      elements.analyzeContext.disabled = false;
    }
  }
}

function clearAnalysisFields() {
  elements.partOfSpeech.value = "";
  elements.meaningEn.value = "";
  elements.meaningZh.value = "";
  elements.ieltsStructure.value = "";
  elements.grammarNoteEn.value = "";
}

function setAnalysisResultsVisible(isVisible) {
  elements.analysisPending.hidden = isVisible;
  elements.analysisResults.hidden = !isVisible;

  for (const control of elements.analysisResults.querySelectorAll(
    "input, select, textarea, button"
  )) {
    control.disabled = !isVisible;
  }

  if (isVisible) {
    updateAudioControlsVisibility();
  }
}

function markAnalysisStale() {
  stopAnalysisTimer();
  analysisRequestId += 1;
  elements.analyzeContext.disabled = false;
  if (
    elements.partOfSpeech.value ||
    elements.meaningEn.value ||
    elements.meaningZh.value ||
    elements.ieltsStructure.value ||
    elements.grammarNoteEn.value
  ) {
    setAnalysisStatus("Expression 或 sentence 已变化，请重新分析当前用法。", true);
  }
}

function startAnalysisTimer() {
  stopAnalysisTimer();
  analysisTimerStartedAt = performance.now();
  elements.analysisTimerValue.value = "0.0";
  elements.analysisTimerValue.textContent = "0.0";
  elements.analysisTimer.hidden = false;
  analysisTimerIntervalId = setInterval(updateAnalysisTimer, 100);
}

function updateAnalysisTimer() {
  const elapsedSeconds = (performance.now() - analysisTimerStartedAt) / 1000;
  const displayValue = elapsedSeconds.toFixed(1);
  elements.analysisTimerValue.value = displayValue;
  elements.analysisTimerValue.textContent = displayValue;
}

function stopAnalysisTimer() {
  if (analysisTimerIntervalId !== null) {
    clearInterval(analysisTimerIntervalId);
    analysisTimerIntervalId = null;
  }
  elements.analysisTimer.hidden = true;
}

async function handleSubmit(event) {
  event.preventDefault();
  setSubmitStatus("");

  if (!ankiReady) {
    setSubmitStatus("请先连接 Anki。", true);
    return;
  }

  if (!(await validateSelectedModel())) {
    setSubmitStatus("所选笔记类型缺少必要字段。", true);
    return;
  }

  const note = collectNote();
  pendingNote = note;
  setSubmitting(true);

  try {
    const duplicates = await findDuplicateNotes(note);
    if (duplicates.length > 0) {
      showDuplicateDialog(note.fields.expression, duplicates);
      return;
    }

    await addNote(note, false);
  } catch (error) {
    setSubmitStatus(`添加失败：${error.message}`, true);
  } finally {
    setSubmitting(false);
  }
}

function collectNote() {
  const expressionType = document.querySelector(
    'input[name="expressionType"]:checked'
  ).value;

  return {
    deckName: elements.deckName.value,
    modelName: elements.modelName.value,
    fields: {
      expression: elements.expression.value.trim(),
      part_of_speech: elements.partOfSpeech.value.trim(),
      sentence: elements.sentence.value.trim(),
      sentence_audio: "",
      meaning_en: elements.meaningEn.value.trim(),
      meaning_zh: elements.meaningZh.value.trim(),
      ielts_structure: elements.ieltsStructure.value.trim(),
      grammar_note_en: elements.grammarNoteEn.value.trim(),
      expression_type: expressionType
    },
    tags: ["browser-capture"]
  };
}

async function findDuplicateNotes(note) {
  const expression = note.fields.expression;
  const query = [
    `note:"${escapeAnkiSearchValue(note.modelName)}"`,
    `expression:"${escapeAnkiSearchValue(expression)}"`
  ].join(" ");

  const noteIds = await invokeAnki("findNotes", { query });
  if (!noteIds.length) {
    return [];
  }

  const notes = await invokeAnki("notesInfo", { notes: noteIds });
  const normalizedTarget = normalizeExpression(expression);

  return notes.filter((existingNote) =>
    normalizeExpression(existingNote.fields?.expression?.value) === normalizedTarget
  );
}

function showDuplicateDialog(expression, duplicates) {
  elements.duplicateTitle.textContent = `“${expression}” 已经存在 ${duplicates.length} 条笔记`;
  elements.duplicateList.replaceChildren();

  for (const note of duplicates) {
    const item = document.createElement("div");
    item.className = "duplicate-item";

    const heading = document.createElement("strong");
    const part = note.fields?.part_of_speech?.value || "未标注词性";
    const definition = note.fields?.meaning_en?.value || "未填写释义";
    heading.textContent = `${part} — ${definition}`;

    const sentence = document.createElement("span");
    sentence.textContent = note.fields?.sentence?.value || "未填写原句";

    item.append(heading, sentence);
    elements.duplicateList.append(item);
  }

  elements.duplicateDialog.showModal();
}

async function addNote(note, allowDuplicate) {
  setSubmitting(true);
  try {
    let finalNote = note;
    if (elements.audioEnabled.checked) {
      setSubmitStatus("正在生成并保存句子音频…");
      finalNote = await attachSentenceAudio(note);
    }

    const noteId = await invokeAnki("addNote", {
      note: {
        ...finalNote,
        options: {
          allowDuplicate,
          duplicateScope: "collection"
        }
      }
    });

    if (!noteId) {
      throw new Error("AnkiConnect 没有返回新笔记 ID");
    }

    await chrome.storage.local.set({
      deckName: finalNote.deckName,
      modelName: finalNote.modelName
    });
    if (elements.syncAfterAdd.checked) {
      await syncAddedNote(noteId);
    } else {
      setSubmitStatus(`已添加到本地 Anki · Note ID ${noteId}`);
    }
  } catch (error) {
    setSubmitStatus(`添加失败：${error.message}`, true);
  } finally {
    pendingNote = null;
    setSubmitting(false);
  }
}

async function syncAddedNote(noteId) {
  elements.retrySync.hidden = true;
  setSubmitStatus(`已添加到本地 Anki · Note ID ${noteId} · 正在同步 AnkiWeb…`);

  try {
    await invokeAnki("sync");
    elements.retrySync.textContent = "重新同步 AnkiWeb";
    setSubmitStatus(`已添加并同步到 AnkiWeb · Note ID ${noteId}`);
  } catch (error) {
    const syncFailure = describeAnkiSyncError(error);
    setSubmitStatus(syncFailure.message, "warning");
    elements.retrySync.textContent = syncFailure.requiresFullSync
      ? "我已在 Anki 完整同步，再试一次"
      : "重新同步 AnkiWeb";
    elements.retrySync.hidden = false;
  }
}

async function retryAnkiWebSync() {
  elements.retrySync.disabled = true;
  setSubmitStatus("卡片已在本地 Anki，正在重新同步 AnkiWeb…");

  try {
    await invokeAnki("sync");
    elements.retrySync.hidden = true;
    elements.retrySync.textContent = "重新同步 AnkiWeb";
    setSubmitStatus("已重新同步到 AnkiWeb。");
  } catch (error) {
    const syncFailure = describeAnkiSyncError(error);
    setSubmitStatus(syncFailure.message, "warning");
    elements.retrySync.textContent = syncFailure.requiresFullSync
      ? "我已在 Anki 完整同步，再试一次"
      : "重新同步 AnkiWeb";
  } finally {
    elements.retrySync.disabled = false;
  }
}

async function attachSentenceAudio(note) {
  const audio = await getOrGenerateAudio(note.fields.sentence);
  const storedFilename = await invokeAnki("storeMediaFile", {
    filename: audio.filename,
    data: audio.base64
  });

  if (!storedFilename) {
    throw new Error("AnkiConnect 未返回音频文件名");
  }

  setAudioStatus(`已保存到 Anki 媒体库：${storedFilename}`);
  return {
    ...note,
    fields: {
      ...note.fields,
      sentence_audio: `[sound:${storedFilename}]`
    }
  };
}

async function getOrGenerateAudio(sentence) {
  const signature = createAudioSignature(sentence);
  if (generatedAudio?.signature === signature) {
    return generatedAudio;
  }
  return generateMiniMaxAudio(sentence);
}

async function generateMiniMaxAudio(sentence) {
  const text = String(sentence || "").replace(/\s+/g, " ").trim();
  const apiKey = elements.minimaxApiKey.value.trim();
  if (!elements.audioEnabled.checked) {
    throw new Error("请先启用 Sentence audio。");
  }
  if (!text) {
    throw new Error("请先填写 sentence。");
  }
  if (!apiKey) {
    throw new Error("请先在扩展中填写 MiniMax API Key。");
  }

  elements.generateAudioPreview.disabled = true;
  setAudioStatus("正在调用 MiniMax 生成英文语音…");

  try {
    const { bytes, signature, filename, base64, durationMs } = await requestSentenceAudio(text, currentAudioSettings(), apiKey);
    invalidateGeneratedAudio();
    const objectUrl = URL.createObjectURL(new Blob([bytes], { type: "audio/mpeg" }));
    generatedAudio = { signature, filename, base64, objectUrl };
    elements.audioPreview.src = objectUrl;
    elements.audioPreview.hidden = false;

    const durationText = durationMs > 0 ? ` · ${(durationMs / 1000).toFixed(1)} 秒` : "";
    setAudioStatus(`试听已生成${durationText}；添加卡片时会保存到 Anki。`);
    return generatedAudio;
  } catch (error) {
    throw new Error(`音频生成失败：${error.message}`);
  } finally {
    elements.generateAudioPreview.disabled = false;
  }
}

function currentAudioSettings() {
  return { model: elements.audioModel.value, voice: elements.audioVoice.value, speed: Number(elements.audioSpeed.value) };
}

function createAudioSignature(sentence, settings = currentAudioSettings()) {
  return JSON.stringify({
    sentence: String(sentence || "").replace(/\s+/g, " ").trim(),
    model: settings.model,
    voice: settings.voice,
    speed: settings.speed,
    format: "mp3"
  });
}

async function createAudioFilename(signature) {
  const digest = await crypto.subtle.digest(
    "SHA-256",
    new TextEncoder().encode(signature)
  );
  const hash = [...new Uint8Array(digest)]
    .map((byte) => byte.toString(16).padStart(2, "0"))
    .join("");
  return `reading_sentence_${hash.slice(0, 24)}.mp3`;
}

function invalidateGeneratedAudio() {
  if (generatedAudio?.objectUrl) {
    URL.revokeObjectURL(generatedAudio.objectUrl);
  }
  generatedAudio = null;
  elements.audioPreview.removeAttribute("src");
  elements.audioPreview.hidden = true;
  elements.audioPreview.load();
}

function updateAudioControlsVisibility() {
  elements.audioControls.hidden = !elements.audioEnabled.checked;
}

function updateAudioSpeedLabel() {
  elements.audioSpeedValue.value = `${Number(elements.audioSpeed.value).toFixed(2)}×`;
  elements.audioSpeedValue.textContent = elements.audioSpeedValue.value;
}

function toggleApiKeyVisibility() {
  const shouldShow = elements.minimaxApiKey.type === "password";
  elements.minimaxApiKey.type = shouldShow ? "text" : "password";
  elements.toggleApiKey.textContent = shouldShow ? "隐藏" : "显示";
}

function setAudioStatus(message, isError = false) {
  elements.audioStatus.textContent = message;
  elements.audioStatus.className = `audio-status ${isError ? "status-error" : "status-success"}`;
}

function setMinimaxStatus(message, isError = false) {
  elements.minimaxStatus.textContent = message;
  elements.minimaxStatus.className = `provider-status ${
    isError ? "status-error" : "status-success"
  }`;
}

async function invokeAnki(action, params = {}) {
  let response;
  try {
    response = await fetch(ANKI_CONNECT_URL, {
      method: "POST",
      body: JSON.stringify({ action, version: 6, params })
    });
  } catch (error) {
    throw new Error("无法访问 127.0.0.1:8765，请确认 Anki 正在运行");
  }

  if (!response.ok) {
    throw new Error(`AnkiConnect 返回 HTTP ${response.status}`);
  }

  const payload = await response.json();
  if (payload.error) {
    throw new Error(payload.error);
  }

  return payload.result;
}

function setExpressionType(type) {
  const radio = document.querySelector(`input[name="expressionType"][value="${type}"]`);
  if (radio) {
    radio.checked = true;
  }
}

function setConnectionState(state, message) {
  elements.connectionBanner.className = `banner banner-${state}`;
  elements.connectionBanner.textContent = message;
}

function setAnalysisStatus(message, isError = false) {
  elements.analysisStatus.textContent = message;
  elements.analysisStatus.classList.toggle("status-error", isError);
}

function setSubmitStatus(message, state = "success") {
  const normalizedState = state === true ? "error" : state === false ? "success" : state;
  elements.submitStatus.textContent = message;
  elements.submitStatus.className = `submit-status status-${normalizedState}`;
  if (!message) {
    elements.retrySync.hidden = true;
  }
}

function setSubmitting(isSubmitting) {
  elements.submitNote.disabled = isSubmitting;
  elements.submitNote.textContent = isSubmitting ? "处理中…" : "添加到 Anki";
}

async function requestContextAnalysis(expression, sentence, apiKey) {
  const content = await requestMiniMaxText([
    {
      role: "system",
      content: [
        "You are a concise English-learning assistant for an IELTS learner.",
        "Analyze only the supplied expression as it is used in the supplied sentence.",
        "Do not list unrelated dictionary senses.",
        "Return part_of_speech as a concise label such as noun, verb, phrasal verb, collocation, idiom, or fixed expression.",
        "meaning_en must be a simple one-sentence English explanation of the contextual meaning.",
        "meaning_zh must be the matching concise Simplified Chinese explanation.",
        "ielts_structure must contain only a genuinely useful IELTS-tested sentence pattern plus a brief English note; otherwise use an empty string.",
        "grammar_note_en must explain the most useful grammar point in one or two simple English sentences.",
        "expression_type must be exactly vocabulary or chunk.",
        "Return only one JSON object with exactly these keys: expression_type, part_of_speech, meaning_en, meaning_zh, ielts_structure, grammar_note_en.",
        "Do not use Markdown or add commentary outside the JSON object."
      ].join(" ")
    },
    {
      role: "user",
      content: JSON.stringify({ expression, sentence })
    }
  ], apiKey);
  return parseMiniMaxContextAnalysisResponse(content);
}

async function requestMiniMaxText(messages, apiKey, {
  url = MINIMAX_CHAT_URL,
  model = MINIMAX_ANALYSIS_MODEL,
  maxCompletionTokens = 1200,
  timeoutMs = 120_000,
  reasoningEffort
} = {}) {
  const body = {
    model,
    stream: false,
    temperature: 0.2,
    max_completion_tokens: maxCompletionTokens,
    messages
  };
  if (reasoningEffort) body.reasoning_effort = reasoningEffort;

  const response = await fetch(url, {
    signal: AbortSignal.timeout(timeoutMs),
    method: "POST",
    headers: {
      Authorization: `Bearer ${apiKey}`,
      "Content-Type": "application/json"
    },
    body: JSON.stringify(body)
  });

  const payload = await response.json().catch(() => null);
  const code = Number(payload?.base_resp?.status_code ?? payload?.error?.code ?? 0);
  if (!response.ok || code || payload?.error) {
    throw describeMiniMaxTextError(response.status, payload, code, model);
  }
  if (!payload) {
    throw new Error("MiniMax 返回了无法解析的响应");
  }

  if (payload.choices?.[0]?.finish_reason === "length") {
    throw new Error("MiniMax 响应被截断，请重试。");
  }
  return payload.choices?.[0]?.message?.content;
}

function describeMiniMaxTextError(status, payload, code, model) {
  const providerMessage = payload?.error?.message ?? payload?.base_resp?.status_msg ?? "";
  let message = status >= 400 ? `MiniMax 返回 HTTP ${status}。` : "MiniMax 请求失败，请检查额度或稍后重试。";
  let modelUnavailable = false;
  if (status === 401 || code === 1004) {
    message = "MiniMax 鉴权失败，请检查当前 API 密钥及所属平台。";
  } else if (status === 429 || [1002, 1039].includes(code)) {
    message = "MiniMax 请求达到速率限制，请稍后重试。";
  } else if (code === 1008) {
    message = "MiniMax 额度或余额不足，请检查账号用量。";
  } else if (
    status === 404 ||
    payload?.error?.code === "model_not_found" ||
    ([200, 400, 403].includes(status) && /\bmodel\b.{0,120}\b(?:not found|not supported|not available|does not exist|unsupported)\b/i.test(providerMessage))
  ) {
    modelUnavailable = true;
    message = `MiniMax 找不到请求的模型或服务（${model}${status >= 400 ? `，HTTP ${status}` : ""}），请检查当前密钥的模型权限。`;
  } else if (status === 403) {
    message = "MiniMax 拒绝访问，请检查当前密钥的服务权限。";
  }

  const requestId = payload?.request_id;
  if (typeof requestId === "string" && /^[0-9a-f]{32}$/i.test(requestId)) {
    message += ` 请求编号 ${requestId}。`;
  }
  return Object.assign(new Error(message), { modelUnavailable });
}

async function requestSentenceAudio(sentence, settings, apiKey) {
  const text = String(sentence || "").replace(/\s+/g, " ").trim();
  if (!text || !apiKey) throw new Error("请填写原句和 MiniMax API Key。");
  const response = await fetch(MINIMAX_TTS_URL, {
    signal: AbortSignal.timeout(120000),
    method: "POST",
    headers: {
      Authorization: `Bearer ${apiKey}`,
      "Content-Type": "application/json"
    },
    body: JSON.stringify({
      model: settings.model,
      text,
      stream: false,
      language_boost: "English",
      output_format: "hex",
      voice_setting: {
        voice_id: settings.voice,
        speed: settings.speed,
        vol: 1,
        pitch: 0
      },
      audio_setting: {
        sample_rate: 32000,
        bitrate: 128000,
        format: "mp3",
        channel: 1
      },
      subtitle_enable: false
    })
  });

  const payload = await response.json().catch(() => null);
  if (!response.ok) {
    throw new Error(`MiniMax 返回 HTTP ${response.status}`);
  }
  if (!payload) {
    throw new Error("MiniMax 返回了无法解析的响应");
  }
  if (payload.base_resp && payload.base_resp.status_code !== 0) {
    throw new Error("MiniMax 语音生成失败，请检查密钥、额度或稍后重试。");
  }

  const audioHex = payload.data?.audio;
  const bytes = hexToBytes(audioHex);
  const signature = createAudioSignature(text, settings);
  const filename = await createAudioFilename(signature);
  const base64 = bytesToBase64(bytes);

  return { bytes, signature, filename, base64, durationMs: Number(payload.extra_info?.audio_length || 0) };
}
