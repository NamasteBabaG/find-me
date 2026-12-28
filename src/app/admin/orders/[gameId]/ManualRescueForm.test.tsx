import React from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { en } from "@/i18n/dictionaries/en";
import { he } from "@/i18n/dictionaries/he";

const f = vi.hoisted(() => ({ t: {} as unknown, record: vi.fn(async () => true), admin: vi.fn(async (): Promise<{ id: string } | null> => ({ id: "admin-1" })) }));
vi.mock("server-only", () => ({}));
vi.mock("@/i18n/server", () => ({ getI18n: async () => ({ t: f.t }) }));
vi.mock("@/lib/server/qa-access", () => ({ requireQaAccess: async () => undefined }));
vi.mock("@/lib/server/session", () => ({ currentAdmin: f.admin }));
vi.mock("@/services/container", () => ({ getContainer: () => ({}) }));
vi.mock("@/services/manual-rescue.service", () => ({ recordManualRescue: f.record }));
vi.mock("next/cache", () => ({ revalidatePath: () => undefined }));
vi.mock("next/navigation", () => ({ redirect: (to: string) => { throw new Error(`redirect ${to}`); }, notFound: () => undefined }));
import { recordManualRescueAction } from "../../actions";
import { ManualRescueForm } from "./ManualRescueForm";

const submit = (fields: Record<string, string>) => {
  const fd = new FormData();
  for (const [key, value] of Object.entries(fields)) fd.set(key, value);
  return recordManualRescueAction(fd);
};
beforeEach(() => { vi.clearAllMocks(); vi.stubGlobal("React", React); });

describe("the manual rescue form", () => {
  it.each([["en", en], ["he", he]])("names every choice in %s", async (_locale, t) => {
    f.t = t;
    const html = renderToStaticMarkup(await ManualRescueForm({ gameId: "game-1" }));
    for (const label of [...Object.values(t.adminManualRescue.kinds), ...Object.values(t.adminManualRescue.reasons)]) expect(html).toContain(label);
    expect(html).toContain('value="game-1"');
  });

  it("records a valid rescue as the signed-in administrator", async () => {
    await expect(submit({ gameId: "game-1", kind: "code-release", reason: "stuck", commit: "ABCDEF1" })).rejects.toThrow("redirect /admin/orders/game-1?manualRescue=recorded");
    expect(f.record).toHaveBeenCalledWith({}, { gameId: "game-1", adminId: "admin-1", rescue: { kind: "code-release", reason: "stuck", commit: "abcdef1" } });
  });

  it("records nothing for unknown codes, or for anyone who is not an administrator", async () => {
    await expect(submit({ gameId: "game-1", kind: "code-release", reason: "stuck", commit: "" })).rejects.toThrow("manualRescue=rejected");
    f.admin.mockResolvedValueOnce(null);
    await expect(submit({ gameId: "game-1", kind: "script", reason: "stuck", commit: "" })).rejects.toThrow("redirect /library");
    expect(f.record).not.toHaveBeenCalled();
  });
});
