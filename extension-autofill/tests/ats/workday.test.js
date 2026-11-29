import { describe, it, expect, beforeAll, beforeEach } from "vitest";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import "../../lib/dom_utils.js";
import "../../lib/portal_detector.js";
import "../../lib/field_extractor.js";
import "../../lib/field_mapper.js";
import "../../lib/fill_engine.js";
import "../../ats/workday.js";
import realAliases from "../../../backend/data/field_aliases.json";

const JAA = globalThis.JAA;
const __dirname = path.dirname(fileURLToPath(import.meta.url));
const fixtureHtml = fs.readFileSync(path.join(__dirname, "..", "fixtures", "workday_form.html"), "utf-8");

describe("Workday ATS fixture", () => {
  beforeAll(() => JAA.setFieldAliases(realAliases));
  beforeEach(() => {
    document.body.innerHTML = fixtureHtml;
  });

  it("is detected via URL", () => {
    expect(JAA.detectPortal("https://acme.wd5.myworkdayjobs.com/en-US/Careers/job/123", document)).toBe("workday");
  });

  it("is detected via DOM signature (data-automation-id) on an unknown domain", () => {
    expect(JAA.detectPortal("https://careers.acme-internal.com/apply", document)).toBe("workday");
  });

  it("reports multi-page", () => {
    expect(JAA.ats.workday.isMultiPage()).toBe(true);
  });

  it("extracts the current-page field types", () => {
    const fields = JAA.extractFields(document.body);
    const types = fields.map((f) => f.field_type).sort();
    expect(types).toEqual(["checkbox", "email", "radio", "select", "select", "tel", "text", "text"].sort());
  });

  it("fills the two native selects (country, state)", async () => {
    const fields = JAA.extractFields(document.body);
    const selects = fields.filter((f) => f.field_type === "select");
    const country = selects.find((f) => f.name === "country");
    const state = selects.find((f) => f.name === "state");

    const countryResult = await JAA.fillField(country, "United States of America");
    const stateResult = await JAA.fillField(state, "Texas");

    expect(countryResult.ok).toBe(true);
    expect(stateResult.ok).toBe(true);
    expect(document.getElementById("wd_country").value).toBe("US");
    expect(document.getElementById("wd_state").value).toBe("TX");
  });

  it("fills the work-eligibility radio group", async () => {
    const fields = JAA.extractFields(document.body);
    const radioField = fields.find((f) => f.field_type === "radio");
    const result = await JAA.fillField(radioField, "Yes");
    expect(result.ok).toBe(true);
    expect(document.getElementById("wd_wa_yes").checked).toBe(true);
  });

  it("finds the Next button and clicks it", () => {
    let clicked = false;
    document
      .querySelector('[data-automation-id="bottom-navigation-next-button"]')
      .addEventListener("click", () => (clicked = true));

    const wasClicked = JAA.ats.workday.clickNext(document);
    expect(wasClicked).toBe(true);
    expect(clicked).toBe(true);
  });

  it("returns false from clickNext when no Next button exists", () => {
    document.querySelector('[data-automation-id="bottom-navigation-next-button"]').remove();
    expect(JAA.ats.workday.clickNext(document)).toBe(false);
  });

  it("finds the repeatable-section Add buttons", () => {
    const buttons = JAA.ats.workday.findAddSectionButtons(document);
    expect(buttons.length).toBe(2);
    expect(buttons.map((b) => b.textContent.trim())).toEqual(
      expect.arrayContaining(["Add Another Work Experience", "Add Education"])
    );
  });
});
