import type { Prisma } from "@prisma/client";
import type { Container } from "../container";
import { sha256Bytes } from "./fixed-sprite";
import { identityRevisionPending } from "./identity-source-revision-state";
import { prepareLocalPatchIdentityReferences } from "./local-patch-identity-reference";
import { subjectUpgradeOf } from "./subject-enrollment";

type Fence = (tx: Prisma.TransactionClient) => Promise<void>;

export class ParallelHideSourceChanged extends Error {
  constructor() { super("LOCAL_PATCH_PARALLEL: the child's reference changed during painting"); }
}

function currentSource(db: Pick<Prisma.TransactionClient, "game">, gameId: string) {
  return db.game.findUniqueOrThrow({ where: { id: gameId }, select: { childProfile: { select: {
    id: true, identityAssetId: true, originalPhotoAssetId: true, photoCropJson: true, ageYears: true, deletedAt: true,
  } } } });
}

/** Scope this snapshot to one wave. Every paint receives its own buffer copies. */
export async function pinParallelHideInputs(c: Container, gameId: string, fence: Fence,
  readArt: (path: string, sha256: string) => Promise<Buffer>, wave: number) {
  const { childProfile } = await currentSource(c.db, gameId);
  if (!childProfile?.identityAssetId || childProfile.deletedAt) throw new ParallelHideSourceChanged();
  const identity = await c.db.asset.findUniqueOrThrow({ where: { id: childProfile.identityAssetId } });
  const sheet = Buffer.from(await c.storage.get(identity.storagePath));
  const identitySha256 = sha256Bytes(sheet);
  const subject = JSON.stringify(await subjectUpgradeOf(c.db, gameId));
  const references = await prepareLocalPatchIdentityReferences(sheet, 13);
  const art = new Map<string, Promise<Buffer>>();
  return {
    wave,
    identityAssetId: identity.id,
    identitySha256,
    identityReferences: () => ({
      ...references, identityPng: Buffer.from(references.identityPng), judgeIdentityPng: Buffer.from(references.judgeIdentityPng),
      ...(references.canonicalIdentityPng ? { canonicalIdentityPng: Buffer.from(references.canonicalIdentityPng) } : {}),
    }),
    identitySheet: () => Buffer.from(sheet),
    readArt: async (path: string, sha256: string) => {
      const key = JSON.stringify([path, sha256]);
      let original = art.get(key);
      if (!original) { original = readArt(path, sha256); art.set(key, original); }
      return Buffer.from(await original);
    },
    fence: async (tx: Prisma.TransactionClient) => {
      await fence(tx);
      const live = await currentSource(tx, gameId);
      if (JSON.stringify(live.childProfile) !== JSON.stringify(childProfile) || await identityRevisionPending(tx, gameId)
        || JSON.stringify(await subjectUpgradeOf(tx, gameId)) !== subject) throw new ParallelHideSourceChanged();
    },
  };
}

export type ParallelHideInputs = Awaited<ReturnType<typeof pinParallelHideInputs>>;
