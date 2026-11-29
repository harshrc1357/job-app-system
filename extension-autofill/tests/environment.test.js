import { describe, it, expect } from "vitest";

describe("jsdom environment capabilities", () => {
  it("has DataTransfer, File, Blob", () => {
    expect(typeof DataTransfer).toBe("function");
    expect(typeof File).toBe("function");
    expect(typeof Blob).toBe("function");
  });

  it("has native value setter descriptor on HTMLInputElement", () => {
    const desc = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value");
    expect(desc && typeof desc.set).toBe("function");
  });

  it("supports KeyboardEvent and MouseEvent", () => {
    const kb = new KeyboardEvent("keydown", { key: "a" });
    expect(kb.key).toBe("a");
    const mouse = new MouseEvent("mousedown", { bubbles: true });
    expect(mouse.bubbles).toBe(true);
  });

  it("supports atob/btoa", () => {
    expect(atob(btoa("hi"))).toBe("hi");
  });
});
