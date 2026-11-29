import { describe, it, expect, beforeEach } from "vitest";
import "../../lib/dom_utils.js";
import "../../lib/field_extractor.js";
import "../../lib/fill_engine.js";

const JAA = globalThis.JAA;

describe("fill_engine", () => {
  beforeEach(() => {
    document.body.innerHTML = "";
  });

  it("fills a text field", async () => {
    document.body.innerHTML = `<input type="text" id="fn" name="first_name" />`;
    const [record] = JAA.extractFields(document.body);
    const result = await JAA.fillField(record, "Alex");
    expect(result.ok).toBe(true);
    expect(document.getElementById("fn").value).toBe("Alex");
  });

  it("types 'Yes'/'No' for a boolean value landing on a free-text field, not the JS literal 'true'/'false'", async () => {
    document.body.innerHTML = `<input type="text" id="relocate" aria-label="Willing to relocate?" />`;
    const [record] = JAA.extractFields(document.body);

    const yes = await JAA.fillField(record, true);
    expect(yes.ok).toBe(true);
    expect(document.getElementById("relocate").value).toBe("Yes");

    const no = await JAA.fillField(record, false);
    expect(no.ok).toBe(true);
    expect(document.getElementById("relocate").value).toBe("No");
  });

  it("fills a textarea", async () => {
    document.body.innerHTML = `<textarea id="why" aria-label="Why us?"></textarea>`;
    const [record] = JAA.extractFields(document.body);
    const result = await JAA.fillField(record, "Because I love building things.");
    expect(result.ok).toBe(true);
    expect(document.getElementById("why").value).toBe("Because I love building things.");
  });

  it("fills a native select by matching option text", async () => {
    document.body.innerHTML = `
      <select id="state" name="state">
        <option value="">Select…</option>
        <option value="TX">Texas</option>
        <option value="CA">California</option>
      </select>
    `;
    const [record] = JAA.extractFields(document.body);
    const result = await JAA.fillField(record, "Texas");
    expect(result.ok).toBe(true);
    expect(document.getElementById("state").value).toBe("TX");
  });

  it("fills a native select by matching option value when text differs", async () => {
    document.body.innerHTML = `
      <select id="wa" name="work_auth">
        <option value="Y">Yes, I am authorized</option>
        <option value="N">No</option>
      </select>
    `;
    const [record] = JAA.extractFields(document.body);
    const result = await JAA.fillField(record, "Y");
    expect(result.ok).toBe(true);
    expect(document.getElementById("wa").value).toBe("Y");
  });

  it("fills a radio group by clicking the matching option", async () => {
    document.body.innerHTML = `
      <fieldset>
        <legend>Work authorized?</legend>
        <label><input type="radio" name="wa" value="yes" id="wa_yes" />Yes</label>
        <label><input type="radio" name="wa" value="no" id="wa_no" />No</label>
      </fieldset>
    `;
    const [record] = JAA.extractFields(document.body);
    const result = await JAA.fillField(record, "Yes");
    expect(result.ok).toBe(true);
    expect(document.getElementById("wa_yes").checked).toBe(true);
    expect(document.getElementById("wa_no").checked).toBe(false);
  });

  it("checks a checkbox for a truthy string value", async () => {
    document.body.innerHTML = `<input type="checkbox" id="agree" name="agree" />`;
    const [record] = JAA.extractFields(document.body);
    const result = await JAA.fillField(record, "true");
    expect(result.ok).toBe(true);
    expect(document.getElementById("agree").checked).toBe(true);
  });

  it("leaves a checkbox unchecked for a falsy value", async () => {
    document.body.innerHTML = `<input type="checkbox" id="agree" name="agree" />`;
    const [record] = JAA.extractFields(document.body);
    const result = await JAA.fillField(record, false);
    expect(result.ok).toBe(true);
    expect(document.getElementById("agree").checked).toBe(false);
  });

  it("uploads a file via base64 payload", async () => {
    document.body.innerHTML = `<input type="file" id="resume" name="resume" />`;
    const [record] = JAA.extractFields(document.body);
    const base64 = btoa("%PDF-1.4 fake resume bytes");
    const result = await JAA.fillField(record, { base64, fileName: "resume.pdf", mimeType: "application/pdf" });
    expect(result.ok).toBe(true);
    const input = document.getElementById("resume");
    expect(input.files.length).toBe(1);
    expect(input.files[0].name).toBe("resume.pdf");
  });

  it("fails gracefully when select has no matching option", async () => {
    document.body.innerHTML = `<select id="s"><option value="a">Apple</option></select>`;
    const [record] = JAA.extractFields(document.body);
    const result = await JAA.fillField(record, "Something totally unrelated xyz");
    expect(result.ok).toBe(false);
  });

  describe("combobox / typeahead", () => {
    it("types into the input and clicks the matching option once it appears", async () => {
      document.body.innerHTML = `
        <input role="combobox" aria-label="School" id="school" />
        <ul id="listbox" role="listbox"></ul>
      `;
      const input = document.getElementById("school");
      const listbox = document.getElementById("listbox");

      // Simulate a react-select-style widget: options render asynchronously
      // shortly after typing starts.
      input.addEventListener("input", () => {
        setTimeout(() => {
          listbox.innerHTML = `
            <li role="option">University of Texas at Austin</li>
            <li role="option">University of Texas at Dallas</li>
          `;
        }, 10);
      });

      const [record] = JAA.extractFields(document.body);
      const result = await JAA.fillField(record, "University of Texas at Austin", { typingDelayMs: 0, timeoutMs: 500, pollMs: 20 });

      expect(result.ok).toBe(true);
      expect(result.matched).toBe("University of Texas at Austin");
    });

    it("returns not-ok when no options ever appear", async () => {
      document.body.innerHTML = `<input role="combobox" aria-label="City" id="city" />`;
      const [record] = JAA.extractFields(document.body);
      const result = await JAA.fillField(record, "Austin", { typingDelayMs: 0, timeoutMs: 100, pollMs: 20 });
      expect(result.ok).toBe(false);
    });

    it("clicks open a trigger-button widget (readonly/disabled input, or a <button>) instead of typing into it", async () => {
      document.body.innerHTML = `
        <button aria-haspopup="listbox" aria-label="State" id="stateTrigger">Select…</button>
        <ul id="listbox" role="listbox" style="display: none;">
          <li role="option">Texas</li>
          <li role="option">California</li>
        </ul>
      `;
      const trigger = document.getElementById("stateTrigger");
      const listbox = document.getElementById("listbox");
      trigger.addEventListener("click", () => {
        listbox.style.display = "block";
      });

      const [record] = JAA.extractFields(document.body);
      expect(record.field_type).toBe("combobox");
      const result = await JAA.fillField(record, "Texas", { timeoutMs: 500, pollMs: 20 });
      expect(result.ok).toBe(true);
      expect(result.matched).toBe("Texas");
    });
  });

  describe("EEO / sensitive-question polarity matching", () => {
    it("classifies negated phrasing as the negative polarity regardless of exact wording", () => {
      expect(JAA.classifyPolarity("I am not a protected veteran")).toBe("negative");
      expect(JAA.classifyPolarity("Not a Veteran")).toBe("negative");
      expect(JAA.classifyPolarity("No, I do not have a disability and have not had one in the past")).toBe("negative");
      expect(JAA.classifyPolarity("I am a protected veteran")).toBe("positive");
      expect(JAA.classifyPolarity("I don't wish to answer")).toBe("decline");
    });

    it("picks the negative-polarity radio option for a 'No' veteran-status value with unpredictable option wording", async () => {
      document.body.innerHTML = `
        <fieldset>
          <legend>Veteran status</legend>
          <label><input type="radio" name="vet" value="v1" id="v1" />I identify as one or more of the classifications of a protected veteran</label>
          <label><input type="radio" name="vet" value="v2" id="v2" />I am not a protected veteran</label>
          <label><input type="radio" name="vet" value="v3" id="v3" />I don't wish to answer</label>
        </fieldset>
      `;
      const [record] = JAA.extractFields(document.body);
      const result = await JAA.fillField(record, "No", { semanticPath: "eeo.veteran_status" });
      expect(result.ok).toBe(true);
      expect(document.getElementById("v2").checked).toBe(true);
      expect(document.getElementById("v1").checked).toBe(false);
    });

    it("picks the negative-polarity select option for a boolean-false sponsorship value", async () => {
      document.body.innerHTML = `
        <select id="sponsor" name="sponsor">
          <option value="a">Yes, I will require sponsorship</option>
          <option value="b">No, I will not require sponsorship</option>
        </select>
      `;
      const [record] = JAA.extractFields(document.body);
      const result = await JAA.fillField(record, false, { semanticPath: "work_authorization.requires_sponsorship" });
      expect(result.ok).toBe(true);
      expect(document.getElementById("sponsor").value).toBe("b");
    });

    it("applies polarity matching to a boolean value even on a profile path with no explicit allowlist entry (regression: used to crash/fail)", async () => {
      document.body.innerHTML = `
        <select id="relocate" name="relocate">
          <option value="a">Yes, willing to relocate</option>
          <option value="b">No, not willing to relocate</option>
        </select>
      `;
      const [record] = JAA.extractFields(document.body);
      // "willing_to_relocate" is a real boolean but isn't in POLARITY_PROFILE_PATHS —
      // it must still route through the polarity matcher instead of crashing
      // in textSimilarity or silently failing to match.
      const result = await JAA.fillField(record, true, { semanticPath: "willing_to_relocate" });
      expect(result.ok).toBe(true);
      expect(document.getElementById("relocate").value).toBe("a");
    });

    it("applies polarity matching to a false boolean on an unlisted path via a radio group", async () => {
      document.body.innerHTML = `
        <fieldset>
          <legend>Open to remote work?</legend>
          <label><input type="radio" name="remote" value="r1" id="r1" />Yes, open to remote</label>
          <label><input type="radio" name="remote" value="r2" id="r2" />No, not open to remote</label>
        </fieldset>
      `;
      const [record] = JAA.extractFields(document.body);
      const result = await JAA.fillField(record, false, { semanticPath: "open_to_remote" });
      expect(result.ok).toBe(true);
      expect(document.getElementById("r2").checked).toBe(true);
      expect(document.getElementById("r1").checked).toBe(false);
    });

    it("does not apply polarity matching to non-polarity profile paths (falls back to plain text matching)", async () => {
      document.body.innerHTML = `
        <select id="race" name="race">
          <option value="asian">Asian</option>
          <option value="other">Not Asian</option>
        </select>
      `;
      const [record] = JAA.extractFields(document.body);
      const result = await JAA.fillField(record, "Asian", { semanticPath: "eeo.race_ethnicity" });
      expect(result.ok).toBe(true);
      expect(document.getElementById("race").value).toBe("asian");
    });
  });
});
