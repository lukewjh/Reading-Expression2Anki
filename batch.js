/* Each row owns its draft and audio; only Anki writes are serialized. */
function initializeBatchMode() {
  const byId = (id) => document.getElementById(id);
  const rows = [];
  let writeQueue = Promise.resolve();
  const enqueue = (operation) => {
    const task = writeQueue.then(operation);
    writeQueue = task.catch(() => {});
    return task;
  };
  const defaults = {
    enabled: byId('batchAudioEnabled'), voice: byId('batchAudioVoice'),
    model: byId('batchAudioModel'), speed: byId('batchAudioSpeed')
  };
  for (const [target, source] of [[defaults.voice, elements.audioVoice], [defaults.model, elements.audioModel]]) {
    target.replaceChildren(...[...source.options].map((option) => option.cloneNode(true)));
    target.value = source.value;
  }
  defaults.enabled.checked = elements.audioEnabled.checked;
  defaults.speed.value = elements.audioSpeed.value;

  function switchMode(batch) {
    byId('singleMode').hidden = batch;
    byId('batchMode').hidden = !batch;
    byId('singleModeButton').setAttribute('aria-pressed', String(!batch));
    byId('batchModeButton').setAttribute('aria-pressed', String(batch));
  }
  byId('singleModeButton').addEventListener('click', () => switchMode(false));
  byId('batchModeButton').addEventListener('click', () => switchMode(true));
  byId('parseBatch').addEventListener('click', () => {
    const status = byId('batchInputStatus');
    try {
      const drafts = AnkiCaptureUtils.parseBatchInput(byId('batchInput').value);
      if (!defaults.speed.checkValidity()) throw new Error('默认语速应为 0.5–1.2，步长为 0.05。');
      for (const draft of drafts) {
        const row = new BatchRow(draft, rows.length + 1);
        rows.push(row);
        byId('batchList').append(row.root);
      }
      byId('batchCount').textContent = `${rows.length} 项`;
      byId('batchInput').value = '';
      status.className = 'status-success';
      status.textContent = `已追加 ${drafts.length} 项，可逐行生成。`;
    } catch (error) {
      status.className = 'status-error';
      status.textContent = error.message;
    }
  });

  function node(tag, className, text) {
    const element = document.createElement(tag);
    if (className) element.className = className;
    if (text !== undefined) element.textContent = text;
    return element;
  }
  function button(text, onClick, className = 'secondary-button') {
    const element = node('button', className, text);
    element.type = 'button';
    element.addEventListener('click', onClick);
    return element;
  }

  class BatchRow {
    constructor(draft, number) {
      this.fields = { ...draft, part_of_speech: '', meaning_en: '', meaning_zh: '', ielts_structure: '', grammar_note_en: '', sentence_audio: '' };
      this.analysisValid = false;
      this.hasAnalysis = false;
      this.audio = null;
      this.busy = false;
      this.noteId = null;
      this.approval = null;
      this.root = node('article', 'batch-row');
      this.root.setAttribute('aria-label', `第 ${number} 项 ${draft.expression}`);
      const heading = node('div', 'batch-row-heading');
      const titleGroup = node('div');
      this.title = node('h3', '', `${number}. ${draft.expression}`);
      this.number = number;
      this.type = node('span', 'batch-type', draft.expression_type === 'chunk' ? 'chunk · 词组 / 句型' : 'vocab · 单词');
      titleGroup.append(this.title, this.type);
      this.timer = node('div', 'race-timer');
      this.timerDot = node('span', 'race-timer-dot');
      this.timerDot.setAttribute('aria-hidden', 'true');
      this.timerValue = node('output', '', '0.0');
      this.timerValue.setAttribute('aria-live', 'off');
      this.timer.append(this.timerDot, this.timerValue, node('span', 'race-timer-unit', '秒'));
      this.timer.hidden = true;
      this.timer.setAttribute('aria-label', '生成耗时');
      heading.append(titleGroup, this.timer);
      this.sample = node('p', 'batch-sample', draft.sentence);
      const audioControls = node('div', 'batch-audio');
      const audioLabel = node('label', 'remember-key');
      this.enabled = node('input');
      this.enabled.type = 'checkbox';
      this.enabled.checked = defaults.enabled.checked;
      audioLabel.append(this.enabled, document.createTextNode('生成例句音频（发送给 MiniMax）'));
      const voiceLabel = node('label', '', '本行音色');
      this.voice = defaults.voice.cloneNode(true);
      this.voice.removeAttribute('id');
      this.voice.value = defaults.voice.value;
      voiceLabel.append(this.voice);
      this.model = defaults.model.value;
      this.speed = Number(defaults.speed.value);
      audioControls.append(audioLabel, voiceLabel);
      this.generateButton = button('生成', () => this.generate());
      this.inspectButton = button('检查', () => {
        this.editor.hidden = !this.editor.hidden;
        this.inspectButton.setAttribute('aria-expanded', String(!this.editor.hidden));
        this.inspectButton.textContent = this.editor.hidden ? '✓ 已检查' : '收起';
      });
      this.inspectButton.setAttribute('aria-expanded', 'false');
      this.addButton = button('导入 Anki', () => this.import(false), 'primary-button');
      const actions = node('div', 'batch-actions');
      actions.append(this.generateButton, this.inspectButton, this.addButton);
      this.status = node('p', 'batch-status', '待生成');
      this.status.setAttribute('role', 'status');
      this.duplicates = node('div', 'batch-duplicates');
      this.duplicates.hidden = true;
      this.retrySync = button('重新同步 AnkiWeb', () => this.retrySynchronization());
      this.retrySync.hidden = true;
      this.editor = node('div', 'batch-editor');
      this.editor.hidden = true;
      this.inputs = {};
      const labels = {
        expression: '单词或词组', expression_type: '类型', sentence: '例句',
        part_of_speech: '当前词性 / 表达类型', meaning_en: '语境释义 · 英文',
        meaning_zh: '语境释义 · 中文', ielts_structure: 'IELTS 句型结构（可选）', grammar_note_en: '语法说明 · 英文'
      };
      for (const [field, label] of Object.entries(labels)) {
        const wrapper = node('div', 'result-field');
        const fieldLabel = node('label', '', label);
        const input = node(field === 'expression_type' ? 'select' : 'textarea');
        input.id = `batch-${number}-${field}`;
        fieldLabel.htmlFor = input.id;
        if (field === 'expression_type') {
          for (const type of ['vocabulary', 'chunk']) {
            const option = node('option', '', type === 'vocabulary' ? 'vocab' : 'chunk');
            option.value = type;
            input.append(option);
          }
        } else input.rows = 2;
        input.value = this.fields[field];
        input.required = field !== 'ielts_structure';
        input.addEventListener('input', () => {
          this.fields[field] = input.value.trim();
          if (field === 'expression' || field === 'sentence') {
            this.analysisValid = false;
            this.setStatus('输入已变化，请重新生成当前语境的内容。', 'warning');
          }
          if (field === 'sentence') this.invalidateAudio();
          this.approval = null;
          this.duplicates.hidden = true;
          this.title.textContent = `${number}. ${this.fields.expression}`;
          this.sample.textContent = this.fields.sentence;
          this.type.textContent = this.fields.expression_type === 'chunk' ? 'chunk · 词组 / 句型' : 'vocab · 单词';
          this.update();
        });
        this.inputs[field] = input;
        wrapper.append(fieldLabel, input);
        this.editor.append(wrapper);
      }
      this.preview = node('audio');
      this.preview.controls = true;
      this.preview.hidden = true;
      this.editor.append(this.preview);
      for (const control of [this.enabled, this.voice]) {
        control.addEventListener('change', () => {
          this.invalidateAudio();
          this.approval = null;
          this.duplicates.hidden = true;
          this.setStatus(this.enabled.checked ? '音频设置已变化，请生成音频后导入。' : '已关闭音频，可在文本生成后导入纯文本卡片。');
          this.update();
        });
      }
      this.root.append(heading, this.sample, audioControls, actions, this.status, this.duplicates, this.retrySync, this.editor);
      this.update();
    }

    settings() { return { model: this.model, voice: this.voice.value, speed: this.speed }; }
    audioReady() { return this.audio?.signature === createAudioSignature(this.fields.sentence, this.settings()); }
    update() {
      const locked = this.busy || Boolean(this.noteId);
      this.generateButton.disabled = locked;
      this.generateButton.textContent = this.busy ? '处理中…' : this.hasAnalysis ? (this.analysisValid && this.enabled.checked && !this.audioReady() ? '重试音频' : '重新生成') : '生成';
      this.inspectButton.disabled = !this.hasAnalysis || this.busy;
      this.addButton.disabled = locked || !this.analysisValid || (this.enabled.checked && !this.audioReady());
      this.addButton.textContent = this.noteId ? '已导入' : '导入 Anki';
      this.enabled.disabled = locked;
      this.voice.disabled = locked || !this.enabled.checked;
      for (const input of Object.values(this.inputs)) input.disabled = locked;
      this.retrySync.disabled = this.busy;
    }
    setStatus(message, state = 'success') {
      this.status.textContent = message;
      this.status.className = `batch-status status-${state}`;
    }
    invalidateAudio() {
      if (this.audio?.objectUrl) URL.revokeObjectURL(this.audio.objectUrl);
      this.audio = null;
      this.preview.removeAttribute('src');
      this.preview.hidden = true;
      this.preview.load();
    }
    async generate() {
      if (this.busy || this.noteId) return;
      const apiKey = elements.minimaxApiKey.value.trim();
      if (!apiKey) { this.setStatus('请先在配置中填写 MiniMax API Key。', 'error'); setConfigExpanded(true); return; }
      if (!this.fields.expression || !this.fields.sentence) { this.setStatus('学习内容和例句不能为空。', 'error'); return; }
      this.busy = true;
      this.approval = null;
      this.duplicates.hidden = true;
      this.update();
      this.timer.hidden = false;
      this.timerDot.hidden = false;
      const started = performance.now();
      const tick = () => { this.timerValue.textContent = ((performance.now() - started) / 1000).toFixed(1); };
      tick();
      const timerId = setInterval(tick, 100);
      try {
        // Audio-only retry preserves user edits to already generated text.
        if (!(this.analysisValid && this.enabled.checked && !this.audioReady())) {
          this.setStatus('正在分析当前语境…');
          const result = await requestContextAnalysis(this.fields.expression, this.fields.sentence, apiKey);
          const selectedType = this.fields.expression_type;
          Object.assign(this.fields, result, { expression_type: selectedType });
          for (const [field, input] of Object.entries(this.inputs)) input.value = this.fields[field];
          this.analysisValid = true;
          this.hasAnalysis = true;
          this.inspectButton.textContent = '✓ 检查';
          this.editor.hidden = true;
          this.inspectButton.setAttribute('aria-expanded', 'false');
        }
        if (this.enabled.checked && !this.audioReady()) {
          this.setStatus('文本已完成，正在生成例句音频…');
          const audio = await requestSentenceAudio(this.fields.sentence, this.settings(), apiKey);
          this.invalidateAudio();
          const objectUrl = URL.createObjectURL(new Blob([audio.bytes], { type: 'audio/mpeg' }));
          this.audio = { signature: audio.signature, filename: audio.filename, base64: audio.base64, objectUrl };
          this.preview.src = objectUrl;
          this.preview.hidden = false;
        }
        this.setStatus('已生成，可检查或导入 Anki。');
      } catch (error) {
        const detail = error.name === 'TimeoutError' ? '请求超时，请重试。' : '生成失败，请检查网络、密钥、额度和音色设置后重试。';
        this.setStatus(this.analysisValid ? `${detail} 文本已保留；可重试音频，或关闭本行音频后导入。` : `${detail} 现有内容已保留。`, 'error');
      } finally {
        clearInterval(timerId);
        tick();
        this.timerDot.hidden = true;
        this.busy = false;
        this.update();
      }
    }
    collectNote() {
      return {
        deckName: elements.deckName.value, modelName: elements.modelName.value,
        fields: { ...this.fields, sentence_audio: '' }, tags: ['browser-capture']
      };
    }
    async import(force) {
      if (this.busy || this.noteId || !this.analysisValid) return;
      if (this.enabled.checked && !this.audioReady()) { this.setStatus('请先生成本行音频，或明确关闭音频。', 'error'); return; }
      for (const [field, input] of Object.entries(this.inputs)) {
        if (field !== 'ielts_structure' && !input.value.trim()) {
          this.editor.hidden = false;
          this.inspectButton.setAttribute('aria-expanded', 'true');
          input.reportValidity();
          this.setStatus('请在检查区域补齐必填字段。', 'error');
          return;
        }
      }
      const note = this.collectNote();
      if (!ankiReady || !note.deckName || !note.modelName) { this.setStatus('请先在配置中连接 Anki 并选择卡组和笔记类型。', 'error'); setConfigExpanded(true); return; }
      const allowDuplicate = force && this.approval === JSON.stringify(note);
      const audio = this.enabled.checked ? this.audio : null;
      const shouldSync = elements.syncAfterAdd.checked;
      this.busy = true;
      this.duplicates.hidden = true;
      this.update();
      this.setStatus('等待导入…');
      await enqueue(async () => {
        try {
          this.setStatus('正在检查笔记类型和重复项…');
          const modelFields = await invokeAnki('modelFieldNames', { modelName: note.modelName });
          if (!REQUIRED_FIELDS.every((field) => modelFields.includes(field))) throw new Error('所选笔记类型缺少必要字段。');
          const duplicates = await findDuplicateNotes(note);
          if (duplicates.length && !allowDuplicate) {
            this.showDuplicates(note, duplicates);
            return;
          }
          if (audio) {
            this.setStatus('正在保存例句音频…');
            const filename = await invokeAnki('storeMediaFile', { filename: audio.filename, data: audio.base64 });
            if (typeof filename !== 'string' || !/^[a-zA-Z0-9_.-]+\.mp3$/.test(filename)) throw new Error('AnkiConnect 未返回有效的音频文件名。');
            note.fields.sentence_audio = `[sound:${filename}]`;
          }
          this.setStatus('正在写入 Anki…');
          const noteId = await invokeAnki('addNote', { note: { ...note, options: { allowDuplicate: Boolean(allowDuplicate), duplicateScope: 'collection' } } });
          if (!noteId) throw new Error('AnkiConnect 没有返回新笔记 ID。');
          // Record local success before any sync operation; retry can never add twice.
          this.noteId = noteId;
          this.approval = null;
          this.setStatus(`已导入本地 Anki · Note ID ${noteId}`);
          this.update();
          if (shouldSync) await this.synchronize();
        } catch (error) {
          this.setStatus(`导入失败：${error.message}`, 'error');
        } finally {
          this.busy = false;
          this.update();
        }
      });
    }
    showDuplicates(note, duplicates) {
      this.approval = JSON.stringify(note);
      this.duplicates.replaceChildren(node('strong', '', `发现 ${duplicates.length} 张相同表达的卡片`));
      for (const existing of duplicates) {
        const item = node('div', 'duplicate-item');
        item.append(node('strong', '', `${existing.fields?.part_of_speech?.value || ''} — ${existing.fields?.meaning_en?.value || ''}`), node('span', '', existing.fields?.sentence?.value || '未填写例句'));
        this.duplicates.append(item);
      }
      this.duplicates.append(button('仍然添加', () => this.import(true), 'danger-button'), button('取消', () => {
        this.approval = null;
        this.duplicates.hidden = true;
        this.setStatus('已取消导入，生成内容已保留。');
      }));
      this.duplicates.hidden = false;
      this.setStatus('发现重复，请检查已有卡片后决定是否仍然添加。', 'warning');
    }
    async synchronize() {
      this.retrySync.hidden = true;
      this.setStatus(`已导入本地 Anki · Note ID ${this.noteId} · 正在同步 AnkiWeb…`);
      try {
        await invokeAnki('sync');
        this.setStatus(`已导入并同步 AnkiWeb · Note ID ${this.noteId}`);
      } catch (error) {
        const failure = describeAnkiSyncError(error);
        this.setStatus(`Note ID ${this.noteId} · ${failure.message}`, 'warning');
        this.retrySync.textContent = failure.requiresFullSync ? '我已在 Anki 完整同步，再试一次' : '重新同步 AnkiWeb';
        this.retrySync.hidden = false;
      }
    }
    async retrySynchronization() {
      if (this.busy || !this.noteId) return;
      this.busy = true;
      this.update();
      this.setStatus('卡片已在本地，等待重新同步…');
      try { await enqueue(() => this.synchronize()); }
      finally { this.busy = false; this.update(); }
    }
  }
}
