// Deterministic field-label -> profile-path matcher. JS port of
// backend/services/field_mapper.py — kept algorithmically identical so a
// field maps the same way whether resolved client-side (fast path) or
// server-side (fill-plan fallback / tests). The alias table itself is fetched
// once from GET /api/extension/field-aliases (by the background worker) and
// handed to this module via setFieldAliases so this file has no network
// dependency and stays unit-testable.
(function (root) {
  "use strict";

  const JAA = root.JAA || (root.JAA = {});

  let ALIASES = [];

  function setFieldAliases(aliases) {
    ALIASES = Array.isArray(aliases) ? aliases : [];
  }

  function getFieldAliases() {
    return ALIASES;
  }

  async function loadFieldAliasesFromStorage() {
    if (typeof chrome === "undefined" || !chrome.storage || !chrome.storage.local) return ALIASES;
    const { fieldAliases } = await chrome.storage.local.get("fieldAliases");
    if (fieldAliases) setFieldAliases(fieldAliases);
    return ALIASES;
  }

  function normalizeLabel(label) {
    let s = (label || "").toLowerCase();
    s = s.replace(/[*:]/g, "");
    s = s.replace(/[^a-z0-9/\s-]/g, " ");
    s = s.replace(/\s+/g, " ").trim();
    return s;
  }

  function tokenSet(text) {
    return new Set(text.split(/[\s/-]+/).filter(Boolean));
  }

  function scoreMatch(labelNorm, alias) {
    if (!labelNorm) return 0.0;
    if (labelNorm === alias) return 1.0;
    if (labelNorm.includes(alias)) {
      return 0.85 + 0.1 * (alias.length / Math.max(labelNorm.length, 1));
    }
    if (alias.includes(labelNorm)) return 0.75;
    const labelTokens = tokenSet(labelNorm);
    const aliasTokens = tokenSet(alias);
    if (labelTokens.size === 0 || aliasTokens.size === 0) return 0.0;
    let overlap = 0;
    for (const t of labelTokens) if (aliasTokens.has(t)) overlap++;
    const union = new Set([...labelTokens, ...aliasTokens]).size;
    const jaccard = overlap / union;
    return jaccard >= 0.6 ? jaccard : 0.0;
  }

  function matchFieldToProfilePath(label, name, fieldId) {
    const candidates = [label, name, fieldId].filter(Boolean).map(normalizeLabel);
    if (candidates.length === 0) return null;

    let bestPath = null;
    let bestScore = 0.0;

    for (const entry of ALIASES) {
      for (const alias of entry.aliases) {
        for (const norm of candidates) {
          const score = scoreMatch(norm, alias);
          if (score > bestScore) {
            bestScore = score;
            bestPath = entry.profile_path;
          }
        }
      }
    }

    if (bestPath !== null && bestScore >= 0.6) return { path: bestPath, score: bestScore };
    return null;
  }

  // User-taught constant answers (profile.custom_answers) are matched the
  // same way as the built-in alias table — normalized label comparison via
  // scoreMatch — but against each saved question's own label, returning the
  // saved answer string directly (there's no profile path). Held to a
  // higher bar than the built-in aliases (0.72 vs 0.6): a saved answer for a
  // specific question shouldn't get grabbed by a vaguely-similar generic
  // field like "Comments".
  const CUSTOM_ANSWER_THRESHOLD = 0.72;

  function matchCustomAnswer(label, name, fieldId, customAnswers) {
    if (!Array.isArray(customAnswers) || customAnswers.length === 0) return null;
    const candidates = [label, name, fieldId].filter(Boolean).map(normalizeLabel);
    if (candidates.length === 0) return null;

    let bestAnswer = null;
    let bestScore = 0.0;
    for (const entry of customAnswers) {
      if (!entry || !entry.label || entry.answer === "" || entry.answer == null) continue;
      const entryNorm = normalizeLabel(entry.label);
      for (const norm of candidates) {
        const score = scoreMatch(norm, entryNorm);
        if (score > bestScore) {
          bestScore = score;
          bestAnswer = entry.answer;
        }
      }
    }
    if (bestAnswer !== null && bestScore >= CUSTOM_ANSWER_THRESHOLD) {
      return { answer: bestAnswer, score: bestScore };
    }
    return null;
  }

  function getProfileValue(profile, path) {
    let node = profile;
    for (const part of path.split(".")) {
      if (Array.isArray(node)) {
        const idx = Number(part);
        if (Number.isNaN(idx) || idx >= node.length) return null;
        node = node[idx];
      } else if (node && typeof node === "object") {
        if (!(part in node)) return null;
        node = node[part];
      } else {
        return null;
      }
    }
    return node;
  }

  Object.assign(JAA, {
    setFieldAliases,
    getFieldAliases,
    loadFieldAliasesFromStorage,
    normalizeLabel,
    matchFieldToProfilePath,
    matchCustomAnswer,
    getProfileValue,
  });
})(typeof window !== "undefined" ? window : globalThis);
