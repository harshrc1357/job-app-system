// Executes a resolved value against a single extracted field record. One
// function per field shape; `fillField` dispatches on record.field_type.
(function (root) {
  "use strict";

  const JAA = root.JAA || (root.JAA = {});

  function textSimilarity(a, b) {
    // Defensive stringification — a raw boolean (e.g. a profile field like
    // willing_to_relocate) has no .toLowerCase and would throw here if it
    // ever reached this far without going through the polarity matcher below.
    const an = (a === null || a === undefined ? "" : String(a)).toLowerCase().trim();
    const bn = (b === null || b === undefined ? "" : String(b)).toLowerCase().trim();
    if (!an || !bn) return 0;
    if (an === bn) return 1;
    // Substring containment is only a meaningful signal once both sides are
    // long enough — otherwise a short option value/code (e.g. "a", "Y", "TX")
    // matches almost any text as a false-positive substring.
    if (an.length >= 3 && bn.length >= 3 && (an.includes(bn) || bn.includes(an))) return 0.8;
    const aTokens = new Set(an.split(/\s+/));
    const bTokens = new Set(bn.split(/\s+/));
    let overlap = 0;
    for (const t of aTokens) if (bTokens.has(t)) overlap++;
    const union = new Set([...aTokens, ...bTokens]).size;
    return union ? overlap / union : 0;
  }

  function bestOptionMatch(options, value, textKey = "text") {
    let best = null;
    let bestScore = 0;
    for (const opt of options) {
      const score = Math.max(
        textSimilarity(opt[textKey], value),
        textSimilarity(opt.value, value)
      );
      if (score > bestScore) {
        bestScore = score;
        best = opt;
      }
    }
    return bestScore >= 0.5 ? best : null;
  }

  // ─── EEO / sensitive-question polarity matching ─────────────────────────
  // Yes/no-shaped disclosure questions (veteran status, disability,
  // Hispanic-or-Latino, sponsorship, citizenship) get phrased wildly
  // differently across ATS platforms — "I am not a protected veteran",
  // "Not a Veteran", "No" all mean the same thing but share no useful
  // substring/token overlap with each other for textSimilarity to catch.
  // What they DO share is a negation marker. So instead of matching the
  // profile value's exact wording against option text, classify both the
  // profile value and each option into { positive | negative | decline },
  // and match on that axis instead.
  const DECLINE_PATTERN = /\b(decline|prefer not|rather not|do ?n['o]?t wish|choose not)\b/;
  const NEGATIVE_PATTERN = /\bnot\b|\bnon-|\bnone\b|\bno\b|n['’]t\b/;

  function classifyPolarity(text) {
    const t = (text || "").toLowerCase();
    if (!t) return null;
    if (DECLINE_PATTERN.test(t)) return "decline";
    if (NEGATIVE_PATTERN.test(t)) return "negative";
    return "positive";
  }

  // Profile values for these fields are booleans (work_authorization.*) or
  // short strings like "No" / "Yes" / "Prefer not to say" (eeo.*) — both
  // collapse onto the same three-way axis as classifyPolarity() above.
  function desiredPolarityFor(value) {
    if (typeof value === "boolean") return value ? "positive" : "negative";
    const v = String(value ?? "").trim().toLowerCase();
    if (!v) return null;
    if (DECLINE_PATTERN.test(v)) return "decline";
    if (/^(no|false|n\/a|not applicable)\b/.test(v)) return "negative";
    if (/^(yes|true)\b/.test(v)) return "positive";
    return null; // free-text category value (e.g. a race/gender name) — not polarity-based
  }

  // Profile paths whose value is a yes/no/decline-shaped *string* rather
  // than a real boolean (eeo.veteran_status = "No", not `false`) — these
  // need to opt in explicitly since desiredPolarityFor() can't tell "No" the
  // string apart from a free-text category pick without knowing the path.
  // Real booleans (see below) don't need an allowlist at all: any boolean
  // profile value IS a yes/no/decline disclosure by definition.
  const POLARITY_PROFILE_PATHS = new Set([
    "eeo.hispanic_or_latino",
    "eeo.veteran_status",
    "eeo.disability_status",
    "work_authorization.requires_sponsorship",
    "work_authorization.authorized_us",
    "work_authorization.us_citizen_or_pr",
  ]);

  function optionsForRecord(record) {
    if (record.options && record.options.length) return record.options;
    const el = record.element;
    if (el && el.tagName === "SELECT") {
      return Array.from(el.options).map((o) => ({ value: o.value, text: o.textContent.trim() }));
    }
    return null;
  }

  // Returns a matched {value?, text} option object, or null if this isn't a
  // polarity-eligible field/value or no option shares the desired polarity.
  function matchEeoOption(record, semanticPath, value) {
    // A raw boolean (willing_to_relocate, open_to_remote, decline_to_answer,
    // any future boolean field) is always polarity-eligible — no allowlist
    // needed. String values ("No", "Prefer not to say") need the path
    // allowlist since a bare string can't be told apart from a category pick.
    const eligible = typeof value === "boolean" || POLARITY_PROFILE_PATHS.has(semanticPath);
    if (!eligible) return null;
    const desired = desiredPolarityFor(value);
    if (!desired) return null;
    const options = optionsForRecord(record);
    if (!options || !options.length) return null;

    const sameAxis = options.filter((o) => classifyPolarity(o.text || o.value) === desired);
    if (!sameAxis.length) return null;
    if (sameAxis.length === 1) return sameAxis[0];
    // Multiple options share the polarity (e.g. several "no"-shaped
    // phrasings) — break the tie with plain text similarity against the
    // human-readable form of the value ("Yes"/"No"), not the JS literal.
    const humanValue = typeof value === "boolean" ? (value ? "Yes" : "No") : String(value);
    return bestOptionMatch(sameAxis, humanValue) || sameAxis[0];
  }

  // ─── Text-like fields ───────────────────────────────────────────────────────
  function fillText(element, value) {
    if (value === null || value === undefined) return { ok: false, reason: "no value" };
    // A boolean profile value (willing_to_relocate, open_to_remote, etc.)
    // landing on a free-text field is still a yes/no question to a human —
    // type "Yes"/"No", not the JS literal "true"/"false".
    const text = typeof value === "boolean" ? (value ? "Yes" : "No") : String(value);
    JAA.setNativeValue(element, text);
    return { ok: true };
  }

  // ─── Native <select> ─────────────────────────────────────────────────────────
  function fillSelect(record, value, semanticPath) {
    const element = record.element || record; // tolerate a bare element for direct callers
    const options = Array.from(element.options).map((o) => ({ value: o.value, text: o.textContent.trim() }));
    const match = matchEeoOption({ options, element }, semanticPath, value) || bestOptionMatch(options, value);
    if (!match) return { ok: false, reason: "no matching option" };
    JAA.setNativeValue(element, match.value);
    return { ok: true, matched: match.text };
  }

  // ─── Radio group ─────────────────────────────────────────────────────────────
  function fillRadio(record, value, semanticPath) {
    const options = record.options || [];
    const match = matchEeoOption(record, semanticPath, value) || bestOptionMatch(options, value);
    if (!match) return { ok: false, reason: "no matching radio option" };
    const idx = options.indexOf(match);
    const el = record.groupElements[idx];
    if (!el) return { ok: false, reason: "matched option has no element" };
    if (!el.checked) {
      JAA.simulateClick(el);
      el.checked = true;
      JAA.dispatchInputEvents(el);
    }
    return { ok: true, matched: match.text };
  }

  // ─── Checkbox ────────────────────────────────────────────────────────────────
  const TRUTHY = new Set(["true", "yes", "agree", "1", "on", "checked"]);
  function fillCheckbox(element, value) {
    const desired = typeof value === "boolean" ? value : TRUTHY.has(String(value).toLowerCase());
    if (element.checked !== desired) {
      JAA.simulateClick(element);
      element.checked = desired;
      JAA.dispatchInputEvents(element);
    }
    return { ok: true };
  }

  // ─── File upload (base64 payload delivered by background) ──────────────────
  function base64ToBlob(base64, mimeType) {
    const binary = atob(base64);
    const bytes = new Uint8Array(binary.length);
    for (let i = 0; i < binary.length; i++) bytes[i] = binary.charCodeAt(i);
    return new Blob([bytes], { type: mimeType });
  }

  async function fillFile(element, payload) {
    if (!payload || !payload.base64) return { ok: false, reason: "no file payload" };
    const mimeType = payload.mimeType || "application/pdf";
    const blob = base64ToBlob(payload.base64, mimeType);
    await JAA.setFileInput(element, blob, payload.fileName || "resume.pdf", mimeType);
    return { ok: true };
  }

  // ─── Combobox / typeahead (react-select style widgets, and click-to-open
  // trigger widgets like Workday's custom selects) ─────────────────────────
  function findVisibleOptionElements() {
    const candidates = JAA.deepQueryAll(root.document, '[role="option"]');
    return candidates.filter(JAA.isVisible);
  }

  async function waitForOptions(timeoutMs = 2000, pollMs = 100) {
    const start = Date.now();
    while (Date.now() - start < timeoutMs) {
      const opts = findVisibleOptionElements();
      if (opts.length > 0) return opts;
      await JAA.sleep(pollMs);
    }
    return [];
  }

  function selectFromOptionElements(optionElements, value, semanticPath) {
    const optionRecords = optionElements.map((el) => ({ el, text: el.textContent.trim() }));
    const match =
      matchEeoOption({ options: optionRecords }, semanticPath, value) || bestOptionMatch(optionRecords, value);
    if (!match) return { ok: false, reason: "no matching option text" };
    JAA.simulateClick(match.el);
    return { ok: true, matched: match.text };
  }

  // A genuine typeahead input accepts keystrokes to filter its option list.
  // A click-to-open trigger (often a <button> or a readonly/disabled
  // display input styled to look like a select — Workday's pattern) does
  // not: typing into it does nothing, so it must be clicked open instead.
  function isTypeableCombobox(element) {
    return element.tagName === "INPUT" && !element.readOnly && !element.disabled;
  }

  async function fillCombobox(element, value, opts = {}) {
    const semanticPath = opts.semanticPath;
    const typeable = isTypeableCombobox(element);
    if (typeable) {
      await JAA.simulateTyping(element, String(value), opts.typingDelayMs ?? 35);
    } else {
      JAA.simulateClick(element);
    }

    let optionElements = await waitForOptions(opts.timeoutMs ?? 2000, opts.pollMs ?? 100);
    if (optionElements.length === 0 && typeable) {
      // Some widgets only open on click even though the input also accepts
      // typed filtering once open — retry once with an explicit click.
      JAA.simulateClick(element);
      optionElements = await waitForOptions(opts.timeoutMs ?? 1500, opts.pollMs ?? 100);
    }
    if (optionElements.length === 0) return { ok: false, reason: "no options appeared" };

    return selectFromOptionElements(optionElements, value, semanticPath);
  }

  // ─── Dispatch ────────────────────────────────────────────────────────────────
  // `opts.semanticPath` (e.g. "eeo.veteran_status") is set by the caller when
  // the field was resolved via the deterministic profile mapper, so
  // select/radio/combobox filling can apply EEO-aware polarity matching
  // instead of plain text similarity. Absent for LLM/RAG-resolved qa fields,
  // which fall back to bestOptionMatch as before.
  async function fillField(record, value, opts = {}) {
    switch (record.field_type) {
      case "text":
      case "email":
      case "tel":
      case "url":
      case "number":
      case "date":
      case "textarea":
        return fillText(record.element, value);
      case "select":
        return fillSelect(record, value, opts.semanticPath);
      case "radio":
        return fillRadio(record, value, opts.semanticPath);
      case "checkbox":
        return fillCheckbox(record.element, value);
      case "file":
        return fillFile(record.element, value);
      case "combobox":
        return fillCombobox(record.element, value, opts);
      default:
        return { ok: false, reason: `unsupported field_type: ${record.field_type}` };
    }
  }

  Object.assign(JAA, {
    fillField,
    fillText,
    fillSelect,
    fillRadio,
    fillCheckbox,
    fillFile,
    fillCombobox,
    bestOptionMatch,
    textSimilarity,
    classifyPolarity,
    desiredPolarityFor,
    matchEeoOption,
  });
})(typeof window !== "undefined" ? window : globalThis);
