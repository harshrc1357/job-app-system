// Scans a document (or shadow root) for fillable form fields and produces a
// flat list of field records: the DOM element(s) plus a plain-object
// description matching the backend's ExtensionField model shape, so the same
// array can be sent to POST /api/extension/fill-plan almost verbatim.
(function (root) {
  "use strict";

  const JAA = root.JAA || (root.JAA = {});

  const TEXTUAL_INPUT_SELECTOR =
    'input[type="text"], input[type="email"], input[type="tel"], input[type="url"], ' +
    'input[type="number"], input[type="date"], input:not([type])';

  // Note: [role="listbox"] is deliberately excluded — it's an options
  // container rendered by a combobox widget, not an independently fillable
  // field. fill_engine locates its [role="option"] children directly once
  // the paired [role="combobox"] input has been typed into.
  //
  // [aria-haspopup="listbox"] covers custom dropdown *trigger* elements that
  // aren't <select> or [role="combobox"] at all — commonly a <button> or
  // <div role="button"> (Workday's selects render this way) that opens a
  // listbox on click rather than accepting typed input. classifyFieldType()
  // routes anything matching isComboboxLike() to field_type "combobox" so
  // fill_engine can pick the right open-strategy (type vs click).
  const FIELD_SELECTOR = [
    TEXTUAL_INPUT_SELECTOR,
    "textarea",
    "select",
    'input[type="file"]',
    'input[type="checkbox"]',
    'input[type="radio"]',
    '[role="combobox"]',
    '[aria-haspopup="listbox"]',
  ].join(", ");

  function findLabelText(el, doc) {
    const document_ = doc || el.ownerDocument;
    if (el.id) {
      const forLabel = document_.querySelector(`label[for="${cssEscape(el.id)}"]`);
      if (forLabel && forLabel.textContent.trim()) return forLabel.textContent.trim();
    }
    const ariaLabel = el.getAttribute("aria-label");
    if (ariaLabel && ariaLabel.trim()) return ariaLabel.trim();

    const labelledBy = el.getAttribute("aria-labelledby");
    if (labelledBy) {
      const texts = labelledBy
        .split(/\s+/)
        .map((id) => document_.getElementById(id))
        .filter(Boolean)
        .map((n) => n.textContent.trim())
        .filter(Boolean);
      if (texts.length) return texts.join(" ");
    }

    const wrappingLabel = el.closest ? el.closest("label") : null;
    if (wrappingLabel && wrappingLabel.textContent.trim()) {
      return wrappingLabel.textContent.replace(el.value || "", "").trim();
    }

    // Fieldset/legend for radio/checkbox groups
    const fieldset = el.closest ? el.closest("fieldset") : null;
    if (fieldset) {
      const legend = fieldset.querySelector("legend");
      if (legend && legend.textContent.trim()) return legend.textContent.trim();
    }

    // Heuristic: nearest preceding heading-ish sibling within a common container
    const container = el.closest ? el.closest("div, li, section") : null;
    if (container) {
      const candidate = container.querySelector("label, .field-label, .label, [class*='label']");
      if (candidate && candidate.textContent.trim() && !candidate.contains(el)) {
        return candidate.textContent.trim();
      }
    }

    if (el.placeholder) return el.placeholder.trim();
    if (el.name) return humanizeName(el.name);
    return "";
  }

  function humanizeName(name) {
    return name
      .replace(/[_-]+/g, " ")
      .replace(/([a-z])([A-Z])/g, "$1 $2")
      .replace(/\[\d+\]/g, "")
      .trim();
  }

  function cssEscape(value) {
    if (root.CSS && root.CSS.escape) return root.CSS.escape(value);
    return String(value).replace(/[^a-zA-Z0-9_-]/g, "\\$&");
  }

  function surroundingContext(el) {
    const container = el.closest ? el.closest("div, li, section, form") : null;
    if (!container) return "";
    return container.textContent.replace(/\s+/g, " ").trim().slice(0, 300);
  }

  // True for anything that behaves like a custom select/typeahead rather
  // than a plain text field: an explicit [role="combobox"], or any element
  // that advertises a listbox/menu popup or autocomplete behavior via ARIA.
  // Deliberately broad — real ATS widgets rarely mark themselves with just
  // role="combobox"; most only set aria-haspopup or aria-autocomplete on
  // whatever element (input, button, div) triggers the dropdown.
  function isComboboxLike(el) {
    const role = (el.getAttribute && el.getAttribute("role")) || "";
    if (role === "combobox") return true;
    const haspopup = ((el.getAttribute && el.getAttribute("aria-haspopup")) || "").toLowerCase();
    if (haspopup === "listbox" || haspopup === "menu" || haspopup === "true") return true;
    if (el.hasAttribute && el.hasAttribute("aria-autocomplete")) return true;
    return false;
  }

  function classifyFieldType(el) {
    if (isComboboxLike(el)) return "combobox";
    const tag = el.tagName;
    if (tag === "TEXTAREA") return "textarea";
    if (tag === "SELECT") return "select";
    if (tag === "INPUT") {
      const type = (el.type || "text").toLowerCase();
      if (["checkbox", "radio", "file", "email", "tel", "url", "number", "date"].includes(type)) return type;
      return "text";
    }
    return "text";
  }

  function extractSelectOptions(selectEl) {
    return Array.from(selectEl.options).map((o) => ({ value: o.value, text: o.textContent.trim() }));
  }

  function buildFieldRecord(el, doc, extra) {
    const fieldType = classifyFieldType(el);
    const record = {
      element: el,
      label: findLabelText(el, doc),
      name: el.name || "",
      field_id: el.id || "",
      field_type: fieldType,
      options: null,
      surrounding_context: surroundingContext(el),
      current_value: el.value || "",
      required: !!el.required || el.getAttribute("aria-required") === "true",
    };
    if (fieldType === "select") record.options = extractSelectOptions(el);
    if (extra) Object.assign(record, extra);
    return record;
  }

  // ─── Radio Group Handling ───────────────────────────────────────────────────
  function extractRadioGroups(radios, doc) {
    const groups = new Map();
    for (const radio of radios) {
      const key = radio.name || `__unnamed_${groups.size}`;
      if (!groups.has(key)) groups.set(key, []);
      groups.get(key).push(radio);
    }
    const records = [];
    for (const [name, group] of groups.entries()) {
      const first = group[0];
      const options = group.map((r) => ({ value: r.value, text: findLabelText(r, doc) }));
      records.push({
        element: first,
        groupElements: group,
        label: findLabelText(first, doc) === options[0].text
          ? radioGroupLabel(first, doc)
          : findLabelText(first, doc),
        name,
        field_id: "",
        field_type: "radio",
        options,
        surrounding_context: surroundingContext(first),
        current_value: (group.find((r) => r.checked) || {}).value || "",
        required: !!first.required,
      });
    }
    return records;
  }

  function radioGroupLabel(radio, doc) {
    const fieldset = radio.closest ? radio.closest("fieldset") : null;
    if (fieldset) {
      const legend = fieldset.querySelector("legend");
      if (legend && legend.textContent.trim()) return legend.textContent.trim();
    }
    return humanizeName(radio.name || "");
  }

  // ─── Main Entry Point ───────────────────────────────────────────────────────
  function extractFields(rootNode) {
    const scanRoot = rootNode || root.document;
    const doc = scanRoot.ownerDocument || root.document;
    const all = JAA.deepQueryAll(scanRoot, FIELD_SELECTOR).filter(JAA.isVisible);

    const radios = all.filter((el) => el.tagName === "INPUT" && el.type === "radio");
    const nonRadios = all.filter((el) => !(el.tagName === "INPUT" && el.type === "radio"));

    const records = nonRadios.map((el) => buildFieldRecord(el, doc));
    records.push(...extractRadioGroups(radios, doc));

    return records;
  }

  function toExtensionField(record) {
    // Strips DOM references — this is the exact shape POSTed to the backend.
    return {
      label: record.label,
      name: record.name,
      field_id: record.field_id,
      field_type: record.field_type,
      options: record.options,
      surrounding_context: record.surrounding_context,
    };
  }

  Object.assign(JAA, {
    extractFields,
    toExtensionField,
    findLabelText,
    classifyFieldType,
    isComboboxLike,
  });
})(typeof window !== "undefined" ? window : globalThis);
