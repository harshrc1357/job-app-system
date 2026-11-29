import { describe, it, expect, beforeAll, beforeEach } from "vitest";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import "../../lib/dom_utils.js";
import "../../lib/portal_detector.js";
import "../../lib/field_extractor.js";
import "../../lib/field_mapper.js";
import "../../lib/fill_engine.js";
import "../../ats/greenhouse.js";
import realAliases from "../../../backend/data/field_aliases.json";

const JAA = globalThis.JAA;
const __dirname = path.dirname(fileURLToPath(import.meta.url));
const fixtureHtml = fs.readFileSync(path.join(__dirname, "..", "fixtures", "greenhouse_form.html"), "utf-8");

describe("Greenhouse ATS fixture", () => {
  beforeAll(() => {
    JAA.setFieldAliases(realAliases);
  });

  beforeEach(() => {
    document.body.innerHTML = fixtureHtml;
  });

  it("is detected via URL", () => {
    expect(JAA.detectPortal("https://boards.greenhouse.io/acme/jobs/123", document)).toBe("greenhouse");
  });

  it("is detected via DOM signature when URL is unknown", () => {
    expect(JAA.detectPortal("https://careers.acme-white-label.com/apply", document)).toBe("greenhouse");
  });

  it("extracts every field type present in the form", () => {
    const fields = JAA.extractFields(document.body);
    const types = fields.map((f) => f.field_type).sort();
    expect(types).toEqual(
      ["checkbox", "combobox", "email", "file", "file", "radio", "select", "tel", "text", "text", "textarea"].sort()
    );
  });

  it("finds resume and cover-letter file inputs via the adapter's targeted selectors", () => {
    const { resume, coverLetter } = JAA.ats.greenhouse.findFileInputs(document);
    expect(resume.id).toBe("resume");
    expect(coverLetter.id).toBe("cover_letter");
  });

  it("deterministically maps the standard identity fields to profile paths", () => {
    const fields = JAA.extractFields(document.body);
    const byName = Object.fromEntries(fields.map((f) => [f.name, f]));

    const firstName = JAA.matchFieldToProfilePath(byName["job_application[first_name]"].label);
    expect(firstName.path).toBe("identity.first_name");

    const email = JAA.matchFieldToProfilePath(byName["job_application[email]"].label);
    expect(email.path).toBe("identity.email");
  });

  it("fills the text fields end-to-end", async () => {
    const fields = JAA.extractFields(document.body);
    const firstNameField = fields.find((f) => f.name === "job_application[first_name]");
    const result = await JAA.fillField(firstNameField, "Alex");
    expect(result.ok).toBe(true);
    expect(document.getElementById("first_name").value).toBe("Alex");
  });

  it("fills the work-authorization radio group", async () => {
    const fields = JAA.extractFields(document.body);
    const radioField = fields.find((f) => f.field_type === "radio");
    const result = await JAA.fillField(radioField, "Yes");
    expect(result.ok).toBe(true);
    expect(document.getElementById("wa_yes").checked).toBe(true);
  });

  it("fills the how-heard select", async () => {
    const fields = JAA.extractFields(document.body);
    const selectField = fields.find((f) => f.field_type === "select");
    const result = await JAA.fillField(selectField, "Referral");
    expect(result.ok).toBe(true);
    expect(document.getElementById("how_heard").value).toBe("referral");
  });

  it("fills the checkbox", async () => {
    const fields = JAA.extractFields(document.body);
    const checkboxField = fields.find((f) => f.field_type === "checkbox");
    const result = await JAA.fillField(checkboxField, true);
    expect(result.ok).toBe(true);
    expect(document.getElementById("voluntary_disclosure").checked).toBe(true);
  });

  it("fills the resume upload input via DataTransfer", async () => {
    const { resume } = JAA.ats.greenhouse.findFileInputs(document);
    const result = await JAA.fillField(
      { element: resume, field_type: "file" },
      { base64: btoa("%PDF-1.4 fake"), fileName: "Alex_Morgan_Resume.pdf", mimeType: "application/pdf" }
    );
    expect(result.ok).toBe(true);
    expect(resume.files[0].name).toBe("Alex_Morgan_Resume.pdf");
  });

  it("fills the School combobox via simulated typeahead", async () => {
    const listbox = document.getElementById("school-listbox");
    const input = document.getElementById("school");
    input.addEventListener("input", () => {
      listbox.innerHTML = '<li role="option">University of Texas at Austin</li>';
    });

    const fields = JAA.extractFields(document.body);
    const comboField = fields.find((f) => f.field_type === "combobox");
    const result = await JAA.fillField(comboField, "University of Texas at Austin", {
      typingDelayMs: 0, timeoutMs: 500, pollMs: 10,
    });
    expect(result.ok).toBe(true);
  });

  it("reports single-page (no multi-page state machine needed)", () => {
    expect(JAA.ats.greenhouse.isMultiPage()).toBe(false);
  });
});
