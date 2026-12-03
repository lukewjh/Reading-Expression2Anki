(() => {
  const prefix = "ielts-generated:";
  const counts = [8, 10, 12];

  async function digest(text) {
    const hash = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(text));
    return Array.from(new Uint8Array(hash), byte => byte.toString(16).padStart(2, "0")).join("");
  }

  async function keyForPage(url) {
    return prefix + await digest(url || "manual");
  }

  function apply(record, change) {
    if (change.type === "clear") return { revision: change.revision, clips: {} };
    const current = record ?? { revision: "", clips: {} };
    if (current.revision !== change.revision || !counts.includes(change.count) ||
        !/^[a-f0-9]{64}$/.test(change.fingerprint)) return null;
    const clip = current.clips[change.fingerprint] ?? { article: change.article, variants: {} };
    const variant = clip.variants[change.count] ?? {};
    let updated;
    switch (change.type) {
      case "direct":
        updated = { ...variant, directGroups: change.groups };
        break;
      case "plan":
        updated = { ...variant, plan: change.plan.map(row =>
          variant.plan?.find(previous => previous.type === row.type && previous.count === row.count) ?? row
        ) };
        break;
      case "row": {
        const plan = variant.plan ?? [];
        const index = plan.findIndex(row => row.type === change.row.type && row.count === change.row.count);
        if (index < 0) return null;
        updated = { ...variant, plan: plan.map((row, position) => position === index ? change.row : row) };
        break;
      }
      default:
        return null;
    }
    updated.custom = change.type !== "direct";
    updated.duration = change.duration;
    return {
      ...current,
      latest: change.fingerprint,
      clips: {
        ...current.clips,
        [change.fingerprint]: { article: change.article, count: change.count, variants: { ...clip.variants, [change.count]: updated } }
      }
    };
  }

  const cache = { prefix, digest, keyForPage, apply };
  globalThis.IeltsGeneratedCache = cache;
  if (typeof module !== "undefined") module.exports = cache;
})();
