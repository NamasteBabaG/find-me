import type { Prisma } from "@prisma/client";
import { expect, it, vi } from "vitest";
import { recordLocalPatchPublicationPolicy } from "../local-patch-publication-policy";

const binding = { gameId: "synthetic", sceneVersion: 13, hideId: "synthetic-unbound", variantId: "synthetic-row",
  attempts: 3, identityAssetId: "identity", identitySha256: "a".repeat(64), assetId: "candidate",
  imageSha256: "b".repeat(64), geometrySha256: "c".repeat(64), judgeJson: JSON.stringify({ foreground: {} }) };

it.each(["P2028", "P2024", "P2034", "other", "live"])("classifies a %s publication probe without allowing the row", async code => {
  const findUnique = vi.fn().mockResolvedValueOnce(null);
  if (code === "live") findUnique.mockResolvedValueOnce({ id: binding.variantId });
  else findUnique.mockRejectedValueOnce(Object.assign(Error("synthetic detail must stay private"), { code }));
  const upsert = vi.fn();
  const tx = { targetVariantAsset: { findUnique }, auditLog: { upsert } } as unknown as Prisma.TransactionClient;
  const message = await recordLocalPatchPublicationPolicy(tx, binding).then(() => "unexpected", (e: Error) => e.message);
  if (code === "live") expect(message).toBe("Unsupported or unresolved local-patch publication quality policy");
  else expect(message).toMatch(new RegExp("^PUBLICATION_DATABASE: " + (code === "other" ? "unavailable" : code)
    + " after [0-9]+ms checking retained evidence$"));
  expect(findUnique).toHaveBeenCalledTimes(2);
  expect(upsert).not.toHaveBeenCalled();
});
