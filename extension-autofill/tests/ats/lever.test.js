import { describe, it, expect, beforeAll, beforeEach } from "vitest";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import "../../lib/dom_utils.js";
import "../../lib/portal_detector.js";
import "../../lib/field_extractor.js";
import "../../lib/field_mapper.js";
import "../../lib/fill_engine.js";
import "../../ats/lever.js";
import realAliases from "../../../backend/data/field_aliases.json";

const JAA = globalThis.JAA;
const __dirname = path.dirname(fileURLToPath(import.meta.url));
const fixtureHtml = fs.readFileSync(path.join(__dirname, "..", "fixtures", "lever_form.html"), "utf-8");

describe("Lever ATS fixture", () => {
  beforeAll(() => JAA.setFieldAliases(realAliases));
  beforeEach(() => {
    document.body.innerHTML = fixtureHtml;
  });

  it("is detected via URL", () => {
    expect(JAA.detectPortal("https://jobs.lever.co/acme/abc-123", document)).toBe("lever");
  });

  it("extracts every field type present in the form", () => {
    const fields = JAA.extractFields(document.body);
    const types = fields.map((f) => f.field_type).sort();
    expect(types).toEqual(
      ["checkbox", "email", "file", "radio", "select", "tel", "text", "text", "textarea"].sort()
    );
  });

  it("finds the resume file input via the adapter", () => {
    const { resume } = JAA.ats.lever.findFileInputs(document);
    expect(resume.id).toBe("resume-upload-input");
  });

  it("maps the full-name field to identity.full_name", () => {
    const fields = JAA.extractFields(document.body);
    const nameField = fields.find((f) => f.name === "name");
    const match = JAA.matchFieldToProfilePath(nameField.label);
    expect(match.path).toBe("identity.full_name");
  });

  it("fills the sponsorship radio group", async () => {
    const fields = JAA.extractFields(document.body);
    const radioField = fields.find((f) => f.field_type === "radio");
    const result = await JAA.fillField(radioField, "No");
    expect(result.ok).toBe(true);
    expect(document.getElementById("sp_no").checked).toBe(true);
  });

  it("fills the gender select using text matching", async () => {
    const fields = JAA.extractFields(document.body);
    const selectField = fields.find((f) => f.field_type === "select");
    const result = await JAA.fillField(selectField, "Decline to self-identify");
    expect(result.ok).toBe(true);
    expect(document.getElementById("lever-eeo-gender").value).toBe("decline");
  });

  it("fills the additional-information textarea", async () => {
    const fields = JAA.extractFields(document.body);
    const textareaField = fields.find((f) => f.field_type === "textarea");
    const result = await JAA.fillField(textareaField, "Excited about this role.");
    expect(result.ok).toBe(true);
    expect(document.getElementById("additional-information").value).toBe("Excited about this role.");
  });

  it("reports single-page", () => {
    expect(JAA.ats.lever.isMultiPage()).toBe(false);
  });
});
