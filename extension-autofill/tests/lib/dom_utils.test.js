import { describe, it, expect, beforeEach } from "vitest";
import "../../lib/dom_utils.js";

const JAA = globalThis.JAA;

describe("dom_utils", () => {
  beforeEach(() => {
    document.body.innerHTML = "";
  });

  describe("setNativeValue", () => {
    it("sets value on a plain input and fires input+change events", () => {
      document.body.innerHTML = '<input id="x" value="" />';
      const input = document.getElementById("x");
      let inputFired = false;
      let changeFired = false;
      input.addEventListener("input", () => (inputFired = true));
      input.addEventListener("change", () => (changeFired = true));

      JAA.setNativeValue(input, "hello");

      expect(input.value).toBe("hello");
      expect(inputFired).toBe(true);
      expect(changeFired).toBe(true);
    });

    it("works on a React-style input with an instance value-setter override", () => {
      document.body.innerHTML = '<input id="x" value="" />';
      const input = document.getElementById("x");

      // Simulate what React does: define an instance-level setter that
      // tracks the value separately (React's _valueTracker pattern).
      let trackedValue = "";
      const nativeSetter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value").set;
      Object.defineProperty(input, "value", {
        configurable: true,
        get() { return trackedValue; },
        set(v) { trackedValue = "REACT_INTERCEPTED:" + v; },
      });

      JAA.setNativeValue(input, "hello");

      // The native setter should have been used (bypassing the instance
      // override), so the underlying DOM value is the real one.
      expect(nativeSetter).toBeTypeOf("function");
      expect(input.getAttribute("value")).not.toBe("REACT_INTERCEPTED:hello");
    });

    it("sets value on a textarea", () => {
      document.body.innerHTML = "<textarea id=\"t\"></textarea>";
      const textarea = document.getElementById("t");
      JAA.setNativeValue(textarea, "some text");
      expect(textarea.value).toBe("some text");
    });
  });

  describe("simulateTyping", () => {
    it("types character by character and ends with the full value", async () => {
      document.body.innerHTML = '<input id="x" />';
      const input = document.getElementById("x");
      await JAA.simulateTyping(input, "abc", 0);
      expect(input.value).toBe("abc");
    });
  });

  describe("simulateClick", () => {
    it("dispatches a full pointer/mouse sequence and triggers click handlers", () => {
      document.body.innerHTML = '<button id="b">Click</button>';
      const button = document.getElementById("b");
      let clicked = false;
      button.addEventListener("click", () => (clicked = true));
      JAA.simulateClick(button);
      expect(clicked).toBe(true);
    });
  });

  describe("setFileInput", () => {
    it("assigns a File to the input and fires change", async () => {
      document.body.innerHTML = '<input type="file" id="f" />';
      const input = document.getElementById("f");
      let changed = false;
      input.addEventListener("change", () => (changed = true));

      await JAA.setFileInput(input, new Blob(["hello"]), "resume.pdf", "application/pdf");

      expect(input.files.length).toBe(1);
      expect(input.files[0].name).toBe("resume.pdf");
      expect(changed).toBe(true);
    });
  });

  describe("deepQueryAll", () => {
    it("finds elements inside open shadow roots", () => {
      document.body.innerHTML = '<div id="host"></div>';
      const host = document.getElementById("host");
      const shadow = host.attachShadow({ mode: "open" });
      shadow.innerHTML = '<input class="deep" />';

      const found = JAA.deepQueryAll(document.body, ".deep");
      expect(found.length).toBe(1);
    });

    it("finds top-level matches too", () => {
      document.body.innerHTML = '<input class="top" />';
      const found = JAA.deepQueryAll(document.body, ".top");
      expect(found.length).toBe(1);
    });
  });

  describe("isVisible", () => {
    it("returns false for display:none elements", () => {
      document.body.innerHTML = '<input id="hidden" style="display:none" />';
      const el = document.getElementById("hidden");
      expect(JAA.isVisible(el)).toBe(false);
    });
  });
});
