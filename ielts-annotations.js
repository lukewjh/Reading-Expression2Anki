function initializePracticeAnnotations(attempt, passageRows, blocks, save) {
  // Earlier versions stored merged highlights separately for each paragraph.
  const storedHighlights = Array.isArray(attempt.highlights) ? attempt.highlights
    : Object.entries(attempt.highlights ?? {}).flatMap(([number, ranges]) =>
      ranges.map(([start, end]) => [{ number: Number(number), start, end }])
    );
  const highlights = attempt.highlights = storedHighlights.map(ranges => ranges.map(restoreRange));
  const notes = attempt.notes ??= [];
  for (const note of notes) note.ranges = note.ranges.map(restoreRange);
  const passagePane = get("passageScroll");
  const panes = [passagePane, get("questionScroll")];
  const menu = get("annotationMenu");
  const highlightText = get("highlightText");
  const annotateHighlight = get("annotateHighlight");
  const annotateNote = get("annotateNote");
  const removeHighlight = get("removeHighlight");
  const clearHighlights = get("clearHighlights");
  const notePopover = get("notePopover");
  const noteText = get("noteText");
  const deleteNote = get("deleteReadingNote");
  let selecting = false;
  let selectedRanges = [];
  let removal = null;
  let editing = null;
  let activeEvidence = null;

  for (const id of blocks.keys()) renderText(id);
  updateClearHighlights();

  const observer = new ResizeObserver(positionPopovers);
  for (const pane of panes) {
    pane.addEventListener("pointerdown", event => {
      if (event.button !== 0 || editing || event.target.closest("input, select, button")) return;
      selecting = true;
      menu.hidden = true;
    });
    pane.addEventListener("scroll", positionPopovers, { passive: true });
    observer.observe(pane);
  }
  document.addEventListener("pointerdown", event => {
    if (removal && !menu.contains(event.target)) {
      removal = null;
      menu.hidden = true;
    }
  });
  document.addEventListener("pointerup", finishSelection);
  document.addEventListener("pointercancel", finishSelection);
  document.addEventListener("selectionchange", updateSelection);
  window.addEventListener("scroll", positionPopovers, { passive: true });
  window.addEventListener("resize", positionPopovers);

  for (const button of [highlightText, annotateHighlight, annotateNote, removeHighlight]) {
    button.addEventListener("mousedown", event => event.preventDefault());
  }
  highlightText.addEventListener("click", applyHighlight);
  annotateHighlight.addEventListener("click", applyHighlight);
  annotateNote.addEventListener("click", () => {
    if (selectedRanges.length) openNote(selectedRanges);
  });
  removeHighlight.addEventListener("click", () => {
    if (!removal) return;
    const { highlight, blockId } = removal;
    const index = highlights.indexOf(highlight);
    clearSelection();
    if (index < 0) return;
    highlights.splice(index, 1);
    for (const range of highlight) renderText(range.blockId);
    save();
    updateClearHighlights();
    focusBlock(blockId);
  });
  clearHighlights.addEventListener("click", () => {
    const passageHighlights = highlights.filter(isPassageSelection);
    for (const highlight of passageHighlights) highlights.splice(highlights.indexOf(highlight), 1);
    const affected = new Set(passageHighlights.flat().map(range => range.blockId));
    for (const id of affected) renderText(id);
    save();
    updateClearHighlights();
    clearSelection();
  });

  get("noteForm").addEventListener("submit", event => {
    event.preventDefault();
    if (!editing) return;
    const text = noteText.value.trim();
    if (!text) {
      noteText.setCustomValidity("Write a note before saving.");
      noteText.reportValidity();
      return;
    }
    const note = editing.note ?? { id: crypto.randomUUID(), ranges: editing.ranges };
    if (!editing.note) notes.push(note);
    note.text = text;
    save();
    closeNote(note.id);
  });
  noteText.addEventListener("input", () => noteText.setCustomValidity(""));
  get("cancelReadingNote").addEventListener("click", () => {
    if (editing) closeNote(editing.note?.id);
  });
  deleteNote.addEventListener("click", () => {
    if (!editing?.note) return;
    notes.splice(notes.indexOf(editing.note), 1);
    save();
    closeNote();
  });
  document.addEventListener("keydown", event => {
    if (event.key !== "Escape" || get("submitDialog").open) return;
    if (editing) {
      event.preventDefault();
      closeNote(editing.note?.id);
    } else if (!menu.hidden) {
      const mark = removal?.mark;
      clearSelection();
      mark?.focus({ preventScroll: true });
    }
  });

  function finishSelection() {
    if (!selecting) return;
    selecting = false;
    updateSelection();
  }

  function updateSelection() {
    if (selecting || editing) return;
    selectedRanges = readSelectedRanges();
    if (selectedRanges.length) removal = null;
    highlightText.disabled = !isPassageSelection(selectedRanges);
    positionPopovers();
  }

  function clearSelection() {
    selectedRanges = [];
    removal = null;
    selecting = false;
    window.getSelection()?.removeAllRanges();
    menu.hidden = true;
    highlightText.disabled = true;
  }

  function isPassageSelection(ranges) {
    return blocks.get(ranges[0]?.blockId)?.pane === passagePane;
  }

  function updateClearHighlights() {
    clearHighlights.hidden = !highlights.some(isPassageSelection);
  }

  function applyHighlight() {
    const ranges = selectedRanges;
    if (!ranges.length) return;
    clearSelection();
    const alreadyHighlighted = highlights.some(highlight => highlight.length === ranges.length &&
      highlight.every(({ blockId, start, end }, index) => {
        const range = ranges[index];
        return blockId === range.blockId && start === range.start && end === range.end;
      }));
    if (alreadyHighlighted) return;
    highlights.push(ranges);
    for (const range of ranges) renderText(range.blockId);
    save();
    updateClearHighlights();
  }

  function openNote(ranges, note = null) {
    if (editing) {
      noteText.focus({ preventScroll: true });
      return;
    }
    editing = { ranges, note };
    clearSelection();
    if (!note) for (const range of ranges) renderText(range.blockId);
    const excerpt = ranges.map(({ blockId, start, end }) => blocks.get(blockId).text.slice(start, end)).join(" ");
    get("noteExcerpt").textContent = excerpt.length > 150 ? excerpt.slice(0, 149) + "…" : excerpt;
    noteText.setCustomValidity("");
    noteText.value = note?.text ?? "";
    deleteNote.hidden = !note;
    notePopover.hidden = false;
    positionPopovers();
    noteText.focus({ preventScroll: true });
  }

  function closeNote(focusId) {
    const { ranges } = editing;
    editing = null;
    notePopover.hidden = true;
    for (const range of ranges) renderText(range.blockId);
    const marker = focusId && get("reading-note-" + focusId);
    if (marker) marker.focus({ preventScroll: true });
    else focusBlock(ranges.at(-1).blockId);
  }

  function focusBlock(blockId) {
    const { node } = blocks.get(blockId);
    node.tabIndex = -1;
    node.focus({ preventScroll: true });
  }

  function renderText(blockId) {
    const { node, text, label } = blocks.get(blockId);
    const marks = highlights.flatMap(highlight =>
      highlight.filter(range => range.blockId === blockId).map(range => ({ ...range, style: "user-mark", highlight }))
    );
    const markers = new Map();
    for (const note of notes) {
      for (const range of note.ranges) {
        if (range.blockId === blockId) marks.push({ ...range, style: "note-mark" });
      }
      const last = note.ranges.at(-1);
      if (last.blockId === blockId) {
        if (!markers.has(last.end)) markers.set(last.end, []);
        markers.get(last.end).push(note);
      }
    }
    if (editing && !editing.note) {
      for (const range of editing.ranges) {
        if (range.blockId === blockId) marks.push({ ...range, style: "note-mark" });
      }
    }
    if (activeEvidence && blockId === "paragraph-" + activeEvidence.paragraph) {
      const start = text.indexOf(activeEvidence.quote);
      if (start >= 0) marks.push({ start, end: start + activeEvidence.quote.length, style: "evidence-mark" });
    }

    const edges = new Set([0, text.length, ...marks.flatMap(({ start, end }) => [start, end])]);
    const points = Array.from(edges).sort((left, right) => left - right);
    const parts = document.createDocumentFragment();
    for (let index = 1; index < points.length; index += 1) {
      const start = points[index - 1];
      const end = points[index];
      const covering = marks.filter(mark => start >= mark.start && end <= mark.end);
      const styles = new Set(covering.map(mark => mark.style));
      const content = text.slice(start, end);
      const segment = styles.size ? element("mark", [...styles].join(" "), content) : document.createTextNode(content);
      // Remove the newest highlight at the clicked position when highlights overlap.
      const highlight = covering.findLast(mark => mark.highlight)?.highlight;
      if (highlight) bindHighlightRemoval(segment, highlight, blockId);
      parts.append(segment);
      for (const note of markers.get(end) ?? []) {
        const button = element("button", "note-indicator");
        button.type = "button";
        button.id = "reading-note-" + note.id;
        button.title = "Open note";
        button.setAttribute("aria-label", `Open note in ${label}`);
        button.addEventListener("click", () => openNote(note.ranges, note));
        parts.append(button);
      }
    }
    node.replaceChildren(parts);
  }

  function bindHighlightRemoval(mark, highlight, blockId) {
    mark.tabIndex = 0;
    mark.setAttribute("role", "button");
    mark.setAttribute("aria-label", mark.textContent + " (highlighted)");
    mark.addEventListener("click", event => {
      if (editing || readSelectedRanges().length) return;
      const line = Array.from(mark.getClientRects()).findIndex(rect =>
        rect.left <= event.clientX && event.clientX <= rect.right &&
        rect.top <= event.clientY && event.clientY <= rect.bottom);
      removal = { highlight, mark, line, blockId };
      positionPopovers();
    });
    mark.addEventListener("keydown", event => {
      if (editing || !["Enter", " "].includes(event.key)) return;
      event.preventDefault();
      clearSelection();
      removal = { highlight, mark, line: -1, blockId };
      positionPopovers();
      removeHighlight.focus({ preventScroll: true });
    });
  }

  function readSelectedRanges() {
    const selection = window.getSelection();
    if (!selection || selection.isCollapsed || !selection.rangeCount) return [];
    const range = selection.getRangeAt(0);
    const pane = panes.find(section => section.contains(range.startContainer) && section.contains(range.endContainer));
    if (!pane) return [];
    return Array.from(blocks).flatMap(([blockId, block]) => {
      if (block.pane !== pane || !range.intersectsNode(block.node)) return [];
      const prefix = document.createRange();
      prefix.selectNodeContents(block.node);
      let start = 0;
      let end = block.text.length;
      // The note buttons have no text nodes, so they do not contribute to text offsets.
      if (block.node.contains(range.startContainer)) {
        prefix.setEnd(range.startContainer, range.startOffset);
        start = prefix.toString().length;
      }
      if (block.node.contains(range.endContainer)) {
        prefix.setEnd(range.endContainer, range.endOffset);
        end = prefix.toString().length;
      }
      return block.text.slice(start, end).trim() ? [{ blockId, start, end }] : [];
    });
  }

  function positionPopovers() {
    if (editing) {
      const marker = editing.note && get("reading-note-" + editing.note.id);
      const bounds = blocks.get(editing.ranges.at(-1).blockId).pane.getBoundingClientRect();
      const anchor = marker?.getBoundingClientRect() ?? findVisibleAnchor(editing.ranges);
      placePopover(notePopover, anchor ?? bounds);
    } else if (!selecting) {
      let anchor;
      if (removal) {
        const bounds = blocks.get(removal.blockId).pane.getBoundingClientRect();
        const rects = Array.from(removal.mark.getClientRects());
        anchor = [rects[removal.line], ...rects].find(rect => isVisibleInPane(rect, bounds));
      } else {
        anchor = findVisibleAnchor(selectedRanges);
      }
      menu.hidden = !anchor;
      if (anchor) {
        annotateHighlight.hidden = Boolean(removal);
        annotateNote.hidden = Boolean(removal);
        removeHighlight.hidden = !removal;
        placePopover(menu, anchor);
      }
    }
  }

  function findVisibleAnchor(ranges) {
    for (const range of [...ranges].reverse()) {
      const { node, pane } = blocks.get(range.blockId);
      const bounds = pane.getBoundingClientRect();
      for (const offset of [range.end - 1, range.start]) {
        const rect = characterRect(node, offset);
        if (isVisibleInPane(rect, bounds)) return rect;
      }
    }
    return null;
  }

  function isVisibleInPane(rect, bounds) {
    return rect && rect.top < Math.min(bounds.bottom, innerHeight) &&
      rect.bottom > Math.max(bounds.top, 0) && rect.right >= bounds.left && rect.left <= bounds.right;
  }

  function revealEvidence(entry) {
    const previous = activeEvidence?.paragraph;
    activeEvidence = entry;
    clearSelection();
    if (previous && previous !== entry.paragraph) renderText("paragraph-" + previous);
    renderText("paragraph-" + entry.paragraph);
    const { row, paragraph } = passageRows[entry.paragraph - 1];
    const evidence = paragraph.querySelector(".evidence-mark") ?? row;
    row.tabIndex = -1;
    row.focus({ preventScroll: true });
    evidence.scrollIntoView({ block: "center" });
    positionPopovers();
  }

  function replaceAnnotations(cache) {
    const nextHighlights = cache.highlights ?? [];
    const nextNotes = cache.notes ?? [];
    const highlightsChanged = JSON.stringify(highlights) !== JSON.stringify(nextHighlights);
    const notesChanged = JSON.stringify(notes) !== JSON.stringify(nextNotes);
    if (!highlightsChanged && !notesChanged) return false;
    const affected = new Set();
    if (highlightsChanged) {
      const incoming = nextHighlights.map(ranges => ranges.map(restoreRange));
      for (const ranges of [...highlights, ...incoming]) for (const range of ranges) affected.add(range.blockId);
      highlights.splice(0, highlights.length, ...incoming);
    }
    if (notesChanged) {
      const incoming = nextNotes.map(note => ({ ...note, ranges: note.ranges.map(restoreRange) }));
      for (const note of [...notes, ...incoming]) for (const range of note.ranges) affected.add(range.blockId);
      notes.splice(0, notes.length, ...incoming);
      if (editing?.note) editing.note = notes.find(note => note.id === editing.note.id);
    }
    clearSelection();
    for (const blockId of affected) if (blocks.has(blockId)) renderText(blockId);
    updateClearHighlights();
    return true;
  }

  return { revealEvidence, replaceAnnotations };
}

function restoreRange({ blockId, number, start, end }) {
  return { blockId: blockId ?? "paragraph-" + number, start, end };
}

function characterRect(textBlock, offset) {
  const walker = document.createTreeWalker(textBlock, NodeFilter.SHOW_TEXT);
  let left = offset;
  for (let node = walker.nextNode(); node; node = walker.nextNode()) {
    if (left < node.length) {
      const range = document.createRange();
      range.setStart(node, left);
      range.setEnd(node, left + 1);
      return range.getBoundingClientRect();
    }
    left -= node.length;
  }
  return null;
}

function placePopover(popover, anchor) {
  const margin = 8;
  const { clientWidth, clientHeight } = document.documentElement;
  const footerTop = document.body.classList.contains("floating-practice") && popover.classList.contains("note-popover")
    ? document.querySelector(".exam-footer").getBoundingClientRect().top
    : clientHeight;
  const above = anchor.top - popover.offsetHeight - margin;
  const below = anchor.bottom + margin;
  const top = below + popover.offsetHeight <= footerTop - margin ? below : above;
  popover.style.left = Math.max(margin, Math.min(anchor.left, clientWidth - popover.offsetWidth - margin)) + "px";
  popover.style.top = Math.max(margin, Math.min(top, footerTop - popover.offsetHeight - margin)) + "px";
}
