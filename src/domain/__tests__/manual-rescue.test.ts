import { describe, expect, it } from "vitest";
import { parseManualRescue } from "../manual-rescue";

describe("parseManualRescue", () => {
  it("accepts known codes and normalizes the commit", () => {
    expect(parseManualRescue({ kind: "code-release", reason: "stuck", commit: " ABCDEF1 " })).toEqual({ kind: "code-release", reason: "stuck", commit: "abcdef1" });
    expect(parseManualRescue({ kind: "script", reason: "budget", commit: "" })).toEqual({ kind: "script", reason: "budget", commit: null });
  });
  it.each([
    ["an unknown kind", { kind: "magic", reason: "stuck", commit: "" }],
    ["free text as a reason", { kind: "script", reason: "the parent wrote", commit: "" }],
    ["a commit that is not a hash", { kind: "script", reason: "stuck", commit: "main" }],
    ["a code release without its commit", { kind: "code-release", reason: "stuck", commit: "" }],
  ])("refuses %s", (_label, input) => expect(parseManualRescue(input)).toBeNull());
});
