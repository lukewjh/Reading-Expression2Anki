(function exposeIelts(root) {
  const MIN_WORDS = 150;
  const MAX_WORDS = 10_000;
  const MAX_PARAGRAPHS = 300;
  const MAX_LENGTH = 100_000;
  const HANDOFF_PREFIX = "ielts-practice:";
  const ROMAN = ["i", "ii", "iii", "iv", "v", "vi", "vii", "viii", "ix", "x", "xi", "xii"];
  const TYPES = {
    choice: "Multiple choice",
    multiple: "Multiple choice · Select more than one",
    facts: "Identifying information",
    views: "Identifying the writer’s views",
    information: "Matching information",
    headings: "Matching headings",
    sentence: "Sentence completion",
    summary: "Summary completion",
    short: "Short-answer questions"
  };
  const TEXT_TYPES = ["sentence", "summary", "short"];
  const JUDGMENTS = {
    facts: ["True", "False", "Not Given"],
    views: ["Yes", "No", "Not Given"]
  };

  function paragraphLabel(index) {
    return index < 26
      ? String.fromCharCode(65 + index)
      : paragraphLabel(Math.floor(index / 26) - 1) + paragraphLabel(index % 26);
  }

  function cleanText(value) {
    return typeof value === "string" ? value.replace(/\s+/g, " ").trim() : "";
  }

  function splitArticle(text) {
    const normalized = text.trim().replace(/\r\n?/g, "\n");
    const separator = /\n[ \t]*\n/.test(normalized) ? /\n[ \t]*\n+/ : /\n/;
    return normalized.split(separator).map(cleanText).filter(Boolean);
  }

  function countWords(text) {
    return text.match(/[\p{L}\p{N}]+(?:['’‐‑-][\p{L}\p{N}]+)*/gu)?.length ?? 0;
  }

  function articleIssue(paragraphs) {
    const text = paragraphs.join(" ");
    const words = countWords(text);
    if (words < MIN_WORDS) return `请提供至少 ${MIN_WORDS} 个词的英文正文。`;
    if (words > MAX_WORDS) return `正文过长，已选 ${words} 词，最多 ${MAX_WORDS} 词。`;
    if (paragraphs.length > MAX_PARAGRAPHS) return `正文段落过多，已选 ${paragraphs.length} 段，最多 ${MAX_PARAGRAPHS} 段。`;
    if (text.length > MAX_LENGTH) return `正文过长，最多 ${MAX_LENGTH} 个字符（含空格）。`;
    return "";
  }

  function normalizeAnswer(value) {
    return cleanText(value).normalize("NFKC").replace(/[’‘]/g, "'").replace(/[‐‑–]/g, "-").toLowerCase();
  }

  function answerFitsLimit(value, { wordLimit, allowNumber }) {
    const tokens = normalizeAnswer(value).split(" ").filter(Boolean);
    const numbers = tokens.filter(token => /^[+-]?\d+(?:[.,:/-]\d+)*(?:%|°)?$/.test(token));
    const words = tokens.length - numbers.length;
    return tokens.length > 0 && words <= wordLimit && numbers.length <= Number(allowNumber);
  }

  function containsAnswer(quote, answer) {
    const phrase = normalizeAnswer(answer).replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
    return new RegExp(String.raw`(?:^|[^\p{L}\p{N}-])${phrase}(?=$|[^\p{L}\p{N}-])`, "u")
      .test(normalizeAnswer(quote));
  }

  function readPracticeJson(content) {
    try {
      const json = content.replace(/<think>[\s\S]*?<\/think>/gi, "").trim()
        .replace(/^```(?:json)?\s*|\s*```$/gi, "");
      return JSON.parse(json);
    } catch {
      throw new Error("MiniMax 未返回完整的题目 JSON。");
    }
  }

  function readGroupList(content, questionCount) {
    const parsed = readPracticeJson(content);
    const groupBounds = questionCount === 12 ? [3, 4] : [2, 3];
    if (!Array.isArray(parsed?.groups) || parsed.groups.length < groupBounds[0] || parsed.groups.length > groupBounds[1]) {
      throw new Error("返回的题组数量不符合要求。");
    }
    return parsed.groups;
  }

  function parsePracticePlan(content, paragraphs, questionCount) {
    const usedTypes = new Set();
    const plan = readGroupList(content, questionCount).map(group => {
      const { type, count } = group ?? {};
      if (!Object.hasOwn(TYPES, type) || usedTypes.has(type)) throw new Error("题型列表包含未知或重复的题型。");
      if (!Number.isInteger(count) || count < 2 || count > questionCount) throw new Error("题型列表中有无效的题量。");
      if (type === "headings" && count > paragraphs.length) throw new Error("标题匹配题的题量超过原文段落数。");
      usedTypes.add(type);
      return { type, count };
    });
    if (plan.reduce((sum, group) => sum + group.count, 0) !== questionCount) {
      throw new Error(`题型列表的题量合计需为 ${questionCount} 题。`);
    }
    return plan;
  }

  function parsePractice(content, paragraphs, questionCount) {
    return normalizeGroups(readGroupList(content, questionCount), paragraphs, questionCount);
  }

  function parsePracticeGroup(content, paragraphs, planItem, previousPrompts) {
    const parsed = readPracticeJson(content);
    const raw = parsed?.groups?.length === 1 ? parsed.groups[0] : parsed;
    const { type, count } = planItem;
    if (raw?.type !== undefined && raw.type !== type) throw new Error("返回的题型与列表不符。");
    if (!Array.isArray(raw?.items) || raw.items.length !== count) throw new Error(`本组需要 ${count} 题。`);
    return normalizeGroups([{ ...raw, type }], paragraphs, count, previousPrompts)[0];
  }

  function normalizeGroups(rawGroups, paragraphs, questionCount, previousPrompts = []) {
    let questionId = 0;
    const usedTypes = new Set();
    const usedPrompts = new Set(previousPrompts.map(prompt => prompt.toLowerCase()));
    const groups = rawGroups.map(raw => {
      const type = raw?.type;
      if (!Object.hasOwn(TYPES, type) || usedTypes.has(type) || !Array.isArray(raw.items) || raw.items.length < 2) {
        throw new Error("题组类型无效、重复，或题组少于两题。");
      }
      usedTypes.add(type);
      const group = { type, title: TYPES[type] };
      const isText = TEXT_TYPES.includes(type);
      if (isText) {
        const { wordLimit, allowNumber } = raw;
        if (!Number.isInteger(wordLimit) || wordLimit < 1 || wordLimit > 4 || typeof allowNumber !== "boolean") {
          throw new Error("填空或简答题的字数限制无效。");
        }
        Object.assign(group, { wordLimit, allowNumber });
      }
      if (Object.hasOwn(JUDGMENTS, type)) {
        group.options = JUDGMENTS[type].map(label => ({ id: label, label }));
      }
      if (type === "information") {
        group.options = paragraphs.map((_, index) => {
          const id = paragraphLabel(index);
          return { id, label: `Paragraph ${id}` };
        });
      }
      if (type === "headings") {
        if (raw.items.length > paragraphs.length) throw new Error("标题匹配题缺少对应段落。");
        group.options = readOptions(raw.options, ROMAN, raw.items.length + 1, ROMAN.length);
      }

      const matchedParagraphs = new Set();
      const matchedHeadings = new Set();
      group.items = raw.items.map(item => {
        const id = ++questionId;
        const invalid = detail => { throw new Error(`第 ${id} 题${detail}。`); };
        const target = item?.paragraph;
        let prompt = cleanText(item?.prompt);
        if (type === "headings") {
          if (!Number.isInteger(target) || !paragraphs[target - 1] || matchedParagraphs.has(target)) {
            invalid("指定的段落无效或重复");
          }
          matchedParagraphs.add(target);
          prompt = `Paragraph ${paragraphLabel(target - 1)}`;
        }
        if (!prompt || prompt.length > 550 || usedPrompts.has(prompt.toLowerCase())) invalid("题干缺失、过长或重复");
        usedPrompts.add(prompt.toLowerCase());
        const explanation = cleanText(item.explanation);
        if (!explanation || explanation.length > 450) invalid("解析缺失或过长");
        if (type === "information") {
          const evidence = readInformationEvidence(item, paragraphs, invalid);
          const answer = paragraphLabel(evidence[0].paragraph - 1);
          const modelAnswer = cleanText(item.answers?.[0]);
          const review = modelAnswer && modelAnswer.toUpperCase() !== answer
            ? `定位引文出现在 ${answer} 段。可对照题干与下方原文中的同义表达。`
            : explanation;
          return { id, prompt, answers: [answer], evidence, explanation: review };
        }
        if (["sentence", "summary"].includes(type) && prompt.split("[[blank]]").length !== 2) {
          invalid("应恰好包含一个空格标记");
        }
        const options = ["choice", "multiple"].includes(type)
          ? readOptions(item.options, ["A", "B", "C", "D", "E", "F"], type === "choice" ? 4 : 5, type === "choice" ? 4 : 6)
          : undefined;
        const optionIds = (options ?? group.options)?.map(option => option.id);
        const answers = Array.isArray(item.answers) ? item.answers.map(cleanText) : [];
        if (!answers.length || answers.some(answer => !answer || answer.length > 100) || new Set(answers.map(normalizeAnswer)).size !== answers.length) {
          invalid("答案无效或重复");
        }
        if (isText) {
          if (answers.length > 3 || !answers.every(answer => answerFitsLimit(answer, group))) invalid("答案超出字数限制");
        } else {
          const validCount = type === "multiple" ? [2, 3].includes(answers.length) : answers.length === 1;
          if (!validCount || !answers.every(answer => optionIds.includes(answer))) {
            invalid(type === "multiple" ? "须提供 2 或 3 个有效的正确选项" : "答案与选项不匹配");
          }
        }

        const isNotGiven = Object.hasOwn(JUDGMENTS, type) && answers[0] === "Not Given";
        if (!Array.isArray(item.evidence) || item.evidence.length > 2 || (!isNotGiven && item.evidence.length === 0)) {
          invalid("原文依据数量不符合要求");
        }
        const evidence = item.evidence.map(entry => {
          const paragraph = entry?.paragraph;
          const quote = cleanText(entry?.quote);
          if (!Number.isInteger(paragraph) || !quote || quote.length > 420 || !paragraphs[paragraph - 1]?.includes(quote)) {
            invalid("引用无法在对应段落中找到");
          }
          return { paragraph, quote };
        });
        if (isText && !answers.every(answer => evidence.some(entry => containsAnswer(entry.quote, answer)))) {
          invalid("答案不是引用中的原词");
        }
        if (type === "headings") {
          if (matchedHeadings.has(answers[0]) || !evidence.some(entry => entry.paragraph === target)) {
            invalid("标题被重复使用或引用不在目标段落");
          }
          matchedHeadings.add(answers[0]);
        }
        return { id, prompt, options, answers, evidence, explanation };
      });
      return group;
    });
    if (questionId !== questionCount) throw new Error(`要求 ${questionCount} 题，实际收到 ${questionId} 题。`);
    return groups;
  }

  function readInformationEvidence(item, paragraphs, invalid) {
    // Also accept the generic evidence format if the model uses it for a matching item.
    const sources = item.matchQuote !== undefined
      ? [item.matchQuote]
      : Array.isArray(item.evidence) ? item.evidence.map(entry => entry?.quote) : [];
    const quotes = [...new Set(sources.map(cleanText))];
    if (!quotes.length || quotes.length > 2 || quotes.some(quote => !quote || quote.length > 420)) {
      invalid("缺少有效的段落定位引文");
    }
    if (quotes.some(quote => !paragraphs.some(text => text.includes(quote)))) {
      invalid("的段落定位引文无法在正文中找到");
    }
    const candidates = paragraphs.flatMap((text, index) =>
      quotes.every(quote => text.includes(quote)) ? [index + 1] : []
    );
    if (!candidates.length) invalid("的定位引文分散在不同段落");
    if (candidates.length > 1) invalid("的定位引文出现在多个段落，无法确定唯一答案");
    return quotes.map(quote => ({ paragraph: candidates[0], quote }));
  }

  function readOptions(values, ids, minimum, maximum) {
    const labels = Array.isArray(values) ? values.map(cleanText) : [];
    if (labels.length < minimum || labels.length > maximum || labels.some(label => !label || label.length > 240) ||
      new Set(labels.map(normalizeAnswer)).size !== labels.length) {
      throw new Error("选项数量、内容或唯一性不符合题型要求。");
    }
    return labels.map((label, index) => ({ id: ids[index], label }));
  }

  function gradeAnswer(group, item, answer) {
    if (TEXT_TYPES.includes(group.type)) {
      if (!answerFitsLimit(answer, group)) return false;
      return item.answers.some(expected => normalizeAnswer(expected) === normalizeAnswer(answer));
    }
    const chosen = Array.isArray(answer) ? answer : [answer];
    return chosen.length === item.answers.length && item.answers.every(expected => chosen.includes(expected));
  }

  const api = {
    HANDOFF_PREFIX, MAX_WORDS, TEXT_TYPES, paragraphLabel, splitArticle, countWords, articleIssue,
    answerFitsLimit, parsePractice, parsePracticePlan, parsePracticeGroup, gradeAnswer
  };
  root.IeltsCore = api;
  if (typeof module !== "undefined" && module.exports) module.exports = api;
})(globalThis);
