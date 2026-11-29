// Cross-checks the JS field_mapper against the actual backend alias table
// (backend/data/field_aliases.json) — the single source of truth both the
// Python and JS matchers are built from. Confirms the two independent
// implementations agree on real data, not just a hand-rolled test fixture.
import { describe, it, expect, beforeAll } from "vitest";
import "../../lib/field_mapper.js";
import realAliases from "../../../backend/data/field_aliases.json";

const JAA = globalThis.JAA;

describe("field_mapper against the real backend alias table", () => {
  beforeAll(() => {
    JAA.setFieldAliases(realAliases);
  });

  it.each([
    ["First Name", "identity.first_name"],
    ["Last Name", "identity.last_name"],
    ["Email Address", "identity.email"],
    ["Phone Number", "identity.phone"],
    ["LinkedIn URL", "links.linkedin"],
    ["GitHub Profile", "links.github"],
    ["Are you legally authorized to work in the United States?", "work_authorization.authorized_us"],
    ["Will you require visa sponsorship?", "work_authorization.requires_sponsorship"],
    ["Gender", "eeo.gender"],
    ["Desired Salary", "salary_expectation"],
    ["When can you start?", "notice_period"],
  ])("maps %s -> %s", (label, expectedPath) => {
    const result = JAA.matchFieldToProfilePath(label);
    expect(result).not.toBeNull();
    expect(result.path).toBe(expectedPath);
  });

  it("does not map an open-ended question to any profile path", () => {
    expect(JAA.matchFieldToProfilePath("Tell us about a challenge you overcame")).toBeNull();
  });
});
