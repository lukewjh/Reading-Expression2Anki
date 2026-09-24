(function exposeUtils(root) {
  function normalizeExpression(value) {
    return String(value || "")
      .replace(/\s+/g, " ")
      .trim()
      .toLocaleLowerCase();
  }

  function inferExpressionType(value) {
    return /\s/.test(String(value || "").trim()) ? "chunk" : "vocabulary";
  }

  function parseMiniMaxContextAnalysisResponse(content) {
    const cleaned = String(content || "")
      .replace(/<think>[\s\S]*?<\/think>/gi, "")
      .replace(/```(?:json)?/gi, "")
      .replace(/```/g, "")
      .trim();
    const start = cleaned.indexOf("{");
    const end = cleaned.lastIndexOf("}");
    if (start < 0 || end <= start) {
      throw new Error("MiniMax 没有返回语境分析对象");
    }

    let parsed;
    try {
      parsed = JSON.parse(cleaned.slice(start, end + 1));
    } catch (error) {
      throw new Error("MiniMax 返回的语境分析格式无效");
    }
    if (!parsed || Array.isArray(parsed) || typeof parsed !== "object") {
      throw new Error("MiniMax 返回的语境分析格式无效");
    }

    const expressionType = String(parsed.expression_type || "").trim().toLowerCase();
    if (!['vocabulary', 'chunk'].includes(expressionType)) {
      throw new Error("MiniMax 返回了无效的 expression_type");
    }

    const result = {
      expression_type: expressionType,
      part_of_speech: String(parsed.part_of_speech || "").trim(),
      meaning_en: String(parsed.meaning_en || "").trim(),
      meaning_zh: String(parsed.meaning_zh || "").trim(),
      ielts_structure: String(parsed.ielts_structure || "").trim(),
      grammar_note_en: String(parsed.grammar_note_en || "").trim()
    };
    for (const field of ["part_of_speech", "meaning_en", "meaning_zh", "grammar_note_en"]) {
      if (!result[field]) {
        throw new Error(`MiniMax 遗漏了字段 ${field}`);
      }
    }
    return result;
  }

  function escapeAnkiSearchValue(value) {
    return String(value || "")
      .replace(/\\/g, "\\\\")
      .replace(/"/g, '\\"');
  }

  function hexToBytes(hex) {
    if (
      typeof hex !== "string" ||
      hex.length === 0 ||
      hex.length % 2 !== 0 ||
      !/^[0-9a-f]+$/i.test(hex)
    ) {
      throw new Error("MiniMax 没有返回有效的 MP3 数据");
    }

    const bytes = new Uint8Array(hex.length / 2);
    for (let index = 0; index < bytes.length; index += 1) {
      bytes[index] = Number.parseInt(hex.slice(index * 2, index * 2 + 2), 16);
    }
    return bytes;
  }

  function bytesToBase64(bytes) {
    let binary = "";
    const chunkSize = 0x8000;
    for (let offset = 0; offset < bytes.length; offset += chunkSize) {
      binary += String.fromCharCode(...bytes.subarray(offset, offset + chunkSize));
    }
    return btoa(binary);
  }

  function describeAnkiSyncError(error) {
    const rawMessage = String(error?.message || error || "未知错误");
    const fullSyncMatch = rawMessage.match(/Sync status\s+([234])\s+not one of\s+\[0,\s*1\]/i);

    if (fullSyncMatch) {
      return {
        requiresFullSync: true,
        message: [
          "Anki 要求先完成一次完整同步。",
          "请在电脑端 Anki 点击同步，并确认要保留电脑端还是 AnkiWeb 端；完成后再重试。",
          "当前卡片仍安全保存在本地 Anki。"
        ].join("")
      };
    }

    return {
      requiresFullSync: false,
      message: `卡片仍安全保存在本地 Anki；同步失败：${rawMessage}`
    };
  }

  function parseBatchInput(source) {
    let items;
    try { items = JSON.parse(source); }
    catch { throw new Error('JSON 格式无效：请使用双引号，并将所有条目放在 [ ] 中。'); }
    if (!Array.isArray(items) || !items.length) throw new Error('请输入至少包含一项的 JSON 数组。');
    return items.map((item, index) => {
      for (const field of ['content', 'type', 'sample']) {
        if (typeof item?.[field] !== 'string' || !item[field].trim()) {
          throw new Error('第 ' + (index + 1) + ' 项的 ' + field + ' 必须是非空字符串。');
        }
      }
      const type = item.type.trim().toLowerCase();
      if (!['vocab', 'vocabulary', 'chunk'].includes(type)) {
        throw new Error('第 ' + (index + 1) + ' 项的 type 只能是 vocab 或 chunk（句型也用 chunk）。');
      }
      return { expression: item.content.trim(), expression_type: type === 'vocab' ? 'vocabulary' : type, sentence: item.sample.trim() };
    });
  }

  const api = {
    parseBatchInput,
    normalizeExpression,
    inferExpressionType,
    parseMiniMaxContextAnalysisResponse,
    escapeAnkiSearchValue,
    hexToBytes,
    bytesToBase64,
    describeAnkiSyncError
  };

  root.AnkiCaptureUtils = api;
  if (typeof module !== "undefined" && module.exports) {
    module.exports = api;
  }
})(globalThis);
