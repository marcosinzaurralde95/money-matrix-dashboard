import { describe, expect, it } from "vitest";
import { alternativeAmount, needsHumanApproval, validateDecision } from "./approval-rules";

describe("Human approval rules from Marcos's plan", () => {
  it("requires review above $100 even when the configured limit is higher", () => {
    expect(needsHumanApproval(100, false, false, 500)).toBe(false);
    expect(needsHumanApproval(100.01, false, false, 500)).toBe(true);
  });
  it("always requires review for real funds", () => {
    expect(needsHumanApproval(1, true, false)).toBe(true);
  });
  it("always requires review for critical settings", () => {
    expect(needsHumanApproval(0, false, true)).toBe(true);
  });
  it("requires a nonblank comment on rejection, but not approval", () => {
    expect(() => validateDecision("rechazado", "  ")).toThrow();
    expect(validateDecision("rechazado", " Reducir gasto ")).toBe("Reducir gasto");
    expect(validateDecision("aprobado", "")).toBe("");
  });
  it("reduces alternatives within the configured approval and budget limits", () => {
    expect(alternativeAmount(500, 100, 500)).toBe(100);
    expect(alternativeAmount(150, 100, 500)).toBe(75);
    expect(alternativeAmount(500, 50, 40)).toBe(40);
    expect(alternativeAmount(500, 0, 500)).toBe(0);
  });
});
