import { describe, it, expect } from "vitest";
import "../../lib/portal_detector.js";

const JAA = globalThis.JAA;

describe("portal_detector", () => {
  it("detects greenhouse from URL", () => {
    expect(JAA.detectPortal("https://boards.greenhouse.io/acme/jobs/123", document)).toBe("greenhouse");
  });

  it("detects lever from URL", () => {
    expect(JAA.detectPortal("https://jobs.lever.co/acme/abc-123", document)).toBe("lever");
  });

  it("detects ashby from URL", () => {
    expect(JAA.detectPortal("https://jobs.ashbyhq.com/acme/job/123", document)).toBe("ashby");
  });

  it("detects workday from URL", () => {
    expect(JAA.detectPortal("https://acme.wd5.myworkdayjobs.com/en-US/Careers/job/123", document)).toBe("workday");
  });

  it("falls back to DOM selectors when the URL is unrecognized", () => {
    document.body.innerHTML = '<div class="posting-page"></div>';
    expect(JAA.detectPortal("https://careers.some-custom-domain.com/apply", document)).toBe("lever");
    document.body.innerHTML = "";
  });

  it("returns generic when nothing matches", () => {
    document.body.innerHTML = "<div>plain page</div>";
    expect(JAA.detectPortal("https://example.com/careers", document)).toBe("generic");
    document.body.innerHTML = "";
  });
});
