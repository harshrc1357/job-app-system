import { describe, it, expect, beforeEach } from "vitest";
import "../../lib/field_mapper.js";

const JAA = globalThis.JAA;

const ALIASES = [
  { profile_path: "identity.first_name", aliases: ["first name", "given name"] },
  { profile_path: "identity.email", aliases: ["email", "email address"] },
  { profile_path: "work_authorization.authorized_us", aliases: ["authorized to work", "legally authorized to work"] },
  { profile_path: "links.linkedin", aliases: ["linkedin", "linkedin url"] },
];

describe("field_mapper", () => {
  beforeEach(() => {
    JAA.setFieldAliases(ALIASES);
  });

  it("matches an exact alias with score 1.0", () => {
    const result = JAA.matchFieldToProfilePath("First Name");
    expect(result).toEqual({ path: "identity.first_name", score: 1.0 });
  });

  it("matches a question-style label containing the alias", () => {
    const result = JAA.matchFieldToProfilePath("What is your email address?");
    expect(result.path).toBe("identity.email");
    expect(result.score).toBeGreaterThanOrEqual(0.6);
  });

  it("matches a long work-authorization question", () => {
    const result = JAA.matchFieldToProfilePath("Are you legally authorized to work in the United States?");
    expect(result.path).toBe("work_authorization.authorized_us");
  });

  it("returns null for unrelated open-ended text", () => {
    const result = JAA.matchFieldToProfilePath("Why do you want to work at this company?");
    expect(result).toBeNull();
  });

  it("returns null for empty input", () => {
    expect(JAA.matchFieldToProfilePath("")).toBeNull();
  });

  it("falls back to name/id hints when label is empty", () => {
    const result = JAA.matchFieldToProfilePath("", "linkedin_url", "");
    expect(result.path).toBe("links.linkedin");
  });

  describe("matchCustomAnswer", () => {
    const CUSTOM = [
      { label: "Are you at least 18 years old?", answer: "Yes" },
      { label: "Do you have a valid driver's license?", answer: "Yes" },
      { label: "Preferred pronouns", answer: "he/him" },
    ];

    it("matches an exactly-worded saved question and returns its answer", () => {
      const result = JAA.matchCustomAnswer("Are you at least 18 years old?", "", "", CUSTOM);
      expect(result.answer).toBe("Yes");
    });

    it("matches a close rewording above the threshold", () => {
      const result = JAA.matchCustomAnswer("Do you have a valid driver's license", "", "", CUSTOM);
      expect(result).not.toBeNull();
      expect(result.answer).toBe("Yes");
    });

    it("does not grab a saved answer for a vaguely-similar generic field", () => {
      // "Comments" shouldn't match any specific saved question.
      expect(JAA.matchCustomAnswer("Comments", "", "", CUSTOM)).toBeNull();
    });

    it("returns null when there are no custom answers", () => {
      expect(JAA.matchCustomAnswer("Preferred pronouns", "", "", [])).toBeNull();
      expect(JAA.matchCustomAnswer("Preferred pronouns", "", "", undefined)).toBeNull();
    });

    it("skips entries with an empty answer", () => {
      const result = JAA.matchCustomAnswer("Preferred pronouns", "", "", [{ label: "Preferred pronouns", answer: "" }]);
      expect(result).toBeNull();
    });
  });

  describe("getProfileValue", () => {
    it("resolves a nested dict path", () => {
      expect(JAA.getProfileValue({ identity: { first_name: "Alex" } }, "identity.first_name")).toBe("Alex");
    });

    it("resolves a list index", () => {
      expect(JAA.getProfileValue({ work_history: [{ company: "Ticker" }] }, "work_history.0.company")).toBe("Ticker");
    });

    it("returns null for an out-of-range list index", () => {
      expect(JAA.getProfileValue({ work_history: [] }, "work_history.0.company")).toBeNull();
    });

    it("returns null for a missing key", () => {
      expect(JAA.getProfileValue({ identity: {} }, "identity.nonexistent")).toBeNull();
    });
  });
});
