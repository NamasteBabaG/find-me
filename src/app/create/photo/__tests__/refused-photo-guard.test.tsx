import React from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { en } from "@/i18n/dictionaries/en";

// A draft whose last photo was refused (a grown-up in the circle). An earlier,
// accepted photo is still stored: it must not carry the draft past the refusal.
const f = vi.hoisted(() => ({ draft: vi.fn(), purchase: vi.fn() }));
vi.mock("next/navigation", () => ({ redirect: (href: string) => { throw Error(`REDIRECT:${href}`); } }));
vi.mock("@/lib/server/session", () => ({ currentUser: async () => ({ id: "owner", email: "owner@example.invalid" }), isAdminEmail: () => false }));
vi.mock("@/lib/server/current-draft", () => ({ currentDraft: f.draft }));
vi.mock("@/i18n/server", () => ({ getI18n: async () => ({ t: en, locale: "en" }), getCurrency: async () => "ILS" }));
vi.mock("@/services/container", () => ({ getContainer: () => ({ db: { childWorldPurchase: { findUnique: f.purchase } } }) }));
vi.mock("@/services/create-flow.service", () => ({
  worldsForDraft: async () => { throw Error("the worlds were read for a refused draft"); },
  searchLevelTerms: async () => { throw Error("checkout terms were read for a refused draft"); },
  sceneVersionForLevel: () => 10, detectiveSelectionEligible: async () => true, draftSummary: async () => null,
}));
import CreateScenesPage from "../../scenes/page";
import CheckoutPage from "@/app/checkout/page";
import CreatePhotoPage from "../page";
import { PhotoUploader } from "../PhotoUploader";

const refused = { id: "draft-refused", ownerId: "owner", familyChildId: "child", status: "PHOTO_REJECTED", lastError: "ADULT_FACE",
  styleVersion: "", searchLevel: null, packageTier: "ONE_WORLD", scenes: [],
  childProfile: { displayName: "Synthetic", ageYears: 8, originalPhotoAssetId: "earlier-accepted-photo", photoCropJson: null } };

function uploader(node: unknown): Record<string, unknown> | undefined {
  if (Array.isArray(node)) return node.map(uploader).find(Boolean);
  if (!React.isValidElement<Record<string, unknown>>(node)) return undefined;
  if (node.type === PhotoUploader) return node.props;
  return uploader(node.props.children);
}

beforeEach(() => { vi.stubGlobal("React", React); f.draft.mockResolvedValue(refused); f.purchase.mockResolvedValue(null); });
afterEach(() => { vi.unstubAllGlobals(); vi.clearAllMocks(); });

describe("a refused photo holds the draft at the photo step", () => {
  it("sends the worlds step back to the photo", async () => {
    await expect(CreateScenesPage({ searchParams: Promise.resolve({ draft: refused.id }) })).rejects.toThrow(`REDIRECT:/create/photo?draft=${refused.id}`);
  });

  it("sends checkout back to the photo, for a new adventure and for a family world purchase", async () => {
    await expect(CheckoutPage({ searchParams: Promise.resolve({ draft: refused.id }) })).rejects.toThrow(`REDIRECT:/create/photo?draft=${refused.id}`);
    f.purchase.mockResolvedValue({ ownerId: "owner", familyChildId: "child", worldSlug: "kingdom", returnGameId: null });
    await expect(CheckoutPage({ searchParams: Promise.resolve({ game: refused.id }) })).rejects.toThrow(`REDIRECT:/create/photo?game=${refused.id}`);
  });

  it("asks for a new photo with the refusal, and offers no saved photo to continue from", async () => {
    const props = uploader(await CreatePhotoPage({ searchParams: Promise.resolve({ draft: refused.id }) }));
    expect(props).toMatchObject({ hasPhoto: false, rejectedCode: "ADULT_FACE", saved: undefined });
  });
});
