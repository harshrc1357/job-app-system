import { describe, it, expect, beforeAll, beforeEach } from "vitest";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import "../../lib/dom_utils.js";
import "../../lib/portal_detector.js";
import "../../lib/field_extractor.js";
import "../../lib/field_mapper.js";
import "../../lib/fill_engine.js";
import "../../ats/ashby.js";
import realAliases from "../../../backend/data/field_aliases.json";

const JAA = globalThis.JAA;
const __dirname = path.dirname(fileURLToPath(import.meta.url));
const fixtureHtml = fs.readFileSync(path.join(__dirname, "..", "fixtures", "ashby_form.html"), "utf-8");

describe("Ashby ATS fixture", () => {
  beforeAll(() => JAA.setFieldAliases(realAliases));
  beforeEach(() => {
    document.body.innerHTML = fixtureHtml;
  });

  it("is detected via URL", () => {
    expect(JAA.detectPortal("https://jobs.ashbyhq.com/acme/job/123", document)).toBe("ashby");
  });

  it("is detected via data-testid DOM signature on an unknown domain", () => {
    expect(JAA.detectPortal("https://careers.acme.com/apply", document)).toBe("ashby");
  });

  it("extracts every field type present in the form", () => {
    const fields = JAA.extractFields(document.body);
    const types = fields.map((f) => f.field_type).sort();
    expect(types).toEqual(
      ["checkbox", "combobox", "email", "file", "file", "radio", "select", "text", "text", "textarea"].sort()
    );
  });

  it("finds resume and cover-letter inputs via data-testid scoping", () => {
    const { resume, coverLetter } = JAA.ats.ashby.findFileInputs(document);
    expect(resume.id).toBe("ashby_resume");
    expect(coverLetter.id).toBe("ashby_cover_letter");
  });

  it("fills the veteran-status radio group (3 options)", async () => {
    const fields = JAA.extractFields(document.body);
    const radioField = fields.find((f) => f.field_type === "radio");
    const result = await JAA.fillField(radioField, "I don't wish to answer");
    expect(result.ok).toBe(true);
    expect(document.getElementById("vet_decline").checked).toBe(true);
  });

  it("fills the location combobox via typeahead", async () => {
    const input = document.getElementById("ashby_location");
    input.insertAdjacentHTML(
      "afterend",
      '<ul id="loc-listbox" role="listbox" style="display:none"></ul>'
    );
    const listbox = document.getElementById("loc-listbox");
    input.addEventListener("input", () => {
      listbox.style.display = "";
      listbox.innerHTML = '<li role="option">Austin, TX, USA</li><li role="option">Austin, MN, USA</li>';
    });

    const fields = JAA.extractFields(document.body);
    const comboField = fields.find((f) => f.field_type === "combobox");
    const result = await JAA.fillField(comboField, "Austin, TX, USA", { typingDelayMs: 0, timeoutMs: 500, pollMs: 10 });
    expect(result.ok).toBe(true);
    expect(result.matched).toBe("Austin, TX, USA");
  });

  it("fills both file uploads independently", async () => {
    const { resume, coverLetter } = JAA.ats.ashby.findFileInputs(document);
    await JAA.fillField({ element: resume, field_type: "file" }, { base64: btoa("resume"), fileName: "resume.pdf" });
    await JAA.fillField({ element: coverLetter, field_type: "file" }, { base64: btoa("cover"), fileName: "cover.pdf" });
    expect(resume.files[0].name).toBe("resume.pdf");
    expect(coverLetter.files[0].name).toBe("cover.pdf");
  });
});
