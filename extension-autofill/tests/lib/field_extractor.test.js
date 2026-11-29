import { describe, it, expect, beforeEach } from "vitest";
import "../../lib/dom_utils.js";
import "../../lib/field_extractor.js";

const JAA = globalThis.JAA;

describe("field_extractor", () => {
  beforeEach(() => {
    document.body.innerHTML = "";
  });

  it("extracts a labelled text input", () => {
    document.body.innerHTML = `
      <label for="fn">First Name</label>
      <input type="text" id="fn" name="first_name" />
    `;
    const fields = JAA.extractFields(document.body);
    expect(fields).toHaveLength(1);
    expect(fields[0].label).toBe("First Name");
    expect(fields[0].field_type).toBe("text");
    expect(fields[0].name).toBe("first_name");
  });

  it("extracts a textarea using aria-label", () => {
    document.body.innerHTML = `<textarea aria-label="Why do you want to work here?" name="why"></textarea>`;
    const fields = JAA.extractFields(document.body);
    expect(fields).toHaveLength(1);
    expect(fields[0].field_type).toBe("textarea");
    expect(fields[0].label).toBe("Why do you want to work here?");
  });

  it("extracts a native select with options", () => {
    document.body.innerHTML = `
      <label for="state">State</label>
      <select id="state" name="state">
        <option value="">Select…</option>
        <option value="TX">Texas</option>
        <option value="CA">California</option>
      </select>
    `;
    const fields = JAA.extractFields(document.body);
    expect(fields).toHaveLength(1);
    expect(fields[0].field_type).toBe("select");
    expect(fields[0].options).toEqual([
      { value: "", text: "Select…" },
      { value: "TX", text: "Texas" },
      { value: "CA", text: "California" },
    ]);
  });

  it("groups radio buttons by name into a single field with options", () => {
    document.body.innerHTML = `
      <fieldset>
        <legend>Are you authorized to work in the US?</legend>
        <label><input type="radio" name="work_auth" value="yes" />Yes</label>
        <label><input type="radio" name="work_auth" value="no" />No</label>
      </fieldset>
    `;
    const fields = JAA.extractFields(document.body);
    expect(fields).toHaveLength(1);
    expect(fields[0].field_type).toBe("radio");
    expect(fields[0].label).toBe("Are you authorized to work in the US?");
    expect(fields[0].options.map((o) => o.value)).toEqual(["yes", "no"]);
    expect(fields[0].groupElements).toHaveLength(2);
  });

  it("extracts a checkbox", () => {
    document.body.innerHTML = `<label><input type="checkbox" name="agree" />I agree to the terms</label>`;
    const fields = JAA.extractFields(document.body);
    expect(fields).toHaveLength(1);
    expect(fields[0].field_type).toBe("checkbox");
    expect(fields[0].label).toContain("agree to the terms");
  });

  it("extracts a file upload input and flags it via label text", () => {
    document.body.innerHTML = `<label for="resume">Resume/CV</label><input type="file" id="resume" name="resume" />`;
    const fields = JAA.extractFields(document.body);
    expect(fields).toHaveLength(1);
    expect(fields[0].field_type).toBe("file");
    expect(fields[0].label).toBe("Resume/CV");
  });

  it("extracts a custom combobox via role attribute", () => {
    document.body.innerHTML = `<input role="combobox" aria-label="School" name="school" />`;
    const fields = JAA.extractFields(document.body);
    expect(fields).toHaveLength(1);
    expect(fields[0].field_type).toBe("combobox");
  });

  it("treats a click-to-open trigger button (aria-haspopup=listbox) as a combobox, not plain text", () => {
    document.body.innerHTML = `<button aria-haspopup="listbox" aria-label="Country">Select…</button>`;
    const fields = JAA.extractFields(document.body);
    expect(fields).toHaveLength(1);
    expect(fields[0].field_type).toBe("combobox");
  });

  it("treats an input with aria-autocomplete as a combobox even without role=combobox", () => {
    document.body.innerHTML = `<input aria-autocomplete="list" aria-label="City" name="city" />`;
    const fields = JAA.extractFields(document.body);
    expect(fields[0].field_type).toBe("combobox");
  });

  it("skips invisible fields", () => {
    document.body.innerHTML = `<input type="text" id="hidden" style="display:none" name="hidden_field" />`;
    const fields = JAA.extractFields(document.body);
    expect(fields).toHaveLength(0);
  });

  it("finds fields inside an open shadow root", () => {
    document.body.innerHTML = `<div id="host"></div>`;
    const host = document.getElementById("host");
    const shadow = host.attachShadow({ mode: "open" });
    shadow.innerHTML = `<input type="text" name="shadow_field" aria-label="Shadow Field" />`;

    const fields = JAA.extractFields(document.body);
    expect(fields).toHaveLength(1);
    expect(fields[0].name).toBe("shadow_field");
  });

  it("toExtensionField strips DOM references", () => {
    document.body.innerHTML = `<input type="text" id="fn" name="first_name" aria-label="First Name" />`;
    const [record] = JAA.extractFields(document.body);
    const stripped = JAA.toExtensionField(record);
    expect(stripped.element).toBeUndefined();
    expect(stripped.label).toBe("First Name");
    expect(stripped.field_type).toBe("text");
  });

  it("falls back to humanized field name when no label is found", () => {
    document.body.innerHTML = `<input type="text" name="preferred_pronoun" />`;
    const fields = JAA.extractFields(document.body);
    expect(fields[0].label).toBe("preferred pronoun");
  });
});
