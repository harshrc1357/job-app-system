// DOM manipulation primitives shared by the field extractor, fill engine, and
// ATS adapters. Loaded as a classic (non-module) script so every file in the
// content_scripts list shares one execution context — everything hangs off
// the `JAA` (Job Application Autofill) namespace on `window`.
//
// No import/export here on purpose: Chrome content scripts in a single
// manifest content_scripts entry execute in the same isolated-world global
// scope, in file order, so later files can reference `JAA.*` directly.
(function (root) {
  "use strict";

  const JAA = root.JAA || (root.JAA = {});

  // ─── Native Value Setter (React-controlled inputs) ─────────────────────────
  // React wraps the native `value` setter on <input>/<textarea> via
  // Object.defineProperty so its own onChange fires only when the *native*
  // setter is invoked directly (bypassing React's instance-level override).
  function nativeSetterFor(element) {
    const tag = element.tagName;
    let proto;
    if (tag === "TEXTAREA") proto = root.HTMLTextAreaElement.prototype;
    else if (tag === "SELECT") proto = root.HTMLSelectElement.prototype;
    else proto = root.HTMLInputElement.prototype;
    const descriptor = Object.getOwnPropertyDescriptor(proto, "value");
    return descriptor && descriptor.set;
  }

  function setNativeValue(element, value) {
    const nativeSetter = nativeSetterFor(element);
    const instanceDescriptor = Object.getOwnPropertyDescriptor(element, "value");
    const instanceSetter = instanceDescriptor && instanceDescriptor.set;
    if (nativeSetter && instanceSetter !== nativeSetter) {
      nativeSetter.call(element, value);
    } else {
      element.value = value;
    }
    dispatchInputEvents(element);
  }

  function dispatchInputEvents(element) {
    element.dispatchEvent(new Event("input", { bubbles: true }));
    element.dispatchEvent(new Event("change", { bubbles: true }));
  }

  // ─── Simulated Typing (for typeahead / combobox widgets) ───────────────────
  // Dispatches a realistic key/input event sequence character-by-character so
  // React comboboxes that listen for keydown/input (not just a value set) open
  // their options list. `delayMs` defaults to a small human-ish gap; pass 0 in
  // tests to run synchronously-fast.
  async function simulateTyping(element, text, delayMs = 35) {
    element.focus();
    setNativeValue(element, "");
    let current = "";
    for (const ch of text) {
      current += ch;
      element.dispatchEvent(new KeyboardEvent("keydown", { key: ch, bubbles: true }));
      setNativeValue(element, current);
      element.dispatchEvent(new KeyboardEvent("keyup", { key: ch, bubbles: true }));
      if (delayMs > 0) await sleep(delayMs);
    }
  }

  function sleep(ms) {
    return new Promise((resolve) => setTimeout(resolve, ms));
  }

  // ─── Click Simulation (React onClick listens for real pointer sequences) ───
  function simulateClick(element) {
    const opts = { bubbles: true, cancelable: true };
    element.dispatchEvent(new MouseEvent("pointerdown", opts));
    element.dispatchEvent(new MouseEvent("mousedown", opts));
    element.dispatchEvent(new MouseEvent("pointerup", opts));
    element.dispatchEvent(new MouseEvent("mouseup", opts));
    element.click();
  }

  // ─── File Upload via DataTransfer ───────────────────────────────────────────
  async function setFileInput(inputEl, blob, fileName, mimeType) {
    const dt = new root.DataTransfer();
    const file = new root.File([blob], fileName, { type: mimeType || "application/pdf" });
    dt.items.add(file);
    inputEl.files = dt.files;
    dispatchInputEvents(inputEl);
  }

  // ─── Deep Query (shadow DOM traversal) ──────────────────────────────────────
  // Cross-origin iframes are handled separately — each frame gets its own
  // content-script instance via manifest `all_frames: true`, so we only need
  // to recurse into (open) shadow roots here, not iframes.
  function deepQueryAll(rootNode, selector) {
    const results = [];
    const stack = [rootNode];
    while (stack.length) {
      const node = stack.pop();
      if (node.querySelectorAll) {
        results.push(...node.querySelectorAll(selector));
        for (const el of node.querySelectorAll("*")) {
          if (el.shadowRoot) stack.push(el.shadowRoot);
        }
      }
    }
    return results;
  }

  // ─── Debounced MutationObserver ─────────────────────────────────────────────
  function observeMutations(targetNode, callback, debounceMs = 400) {
    let timer = null;
    const observer = new MutationObserver(() => {
      if (timer) clearTimeout(timer);
      timer = setTimeout(callback, debounceMs);
    });
    observer.observe(targetNode, { childList: true, subtree: true, attributes: false });
    return observer;
  }

  // Walks the ancestor chain checking computed style rather than relying on
  // getClientRects()/getBoundingClientRect() — those require a real layout
  // engine (absent in jsdom, which always reports empty rects) and, more
  // importantly, a descendant's OWN computed `display` does not become
  // "none" just because an ancestor is hidden, so a single-element style
  // check would miss "hidden because a parent container is collapsed."
  function isVisible(element) {
    if (!element) return false;
    let node = element;
    while (node && node.nodeType === 1) {
      if (node.hidden) return false;
      const style = root.getComputedStyle ? root.getComputedStyle(node) : null;
      if (style && (style.display === "none" || style.visibility === "hidden")) return false;
      node = node.parentElement;
    }
    return true;
  }

  function closestByText(elements, text) {
    const target = (text || "").trim().toLowerCase();
    return elements.find((el) => (el.textContent || "").trim().toLowerCase() === target);
  }

  Object.assign(JAA, {
    setNativeValue,
    dispatchInputEvents,
    simulateTyping,
    simulateClick,
    setFileInput,
    deepQueryAll,
    observeMutations,
    isVisible,
    closestByText,
    sleep,
  });
})(typeof window !== "undefined" ? window : globalThis);
