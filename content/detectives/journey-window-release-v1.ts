import { sourcePlacementSha256 } from '../../src/domain/scene/source-placement-release';
import { sourceBodyManifestSchema } from '../../src/domain/scene/source-body-repair';
import { SOURCE_BODY_REPAIR_MANIFEST } from './source-body-repair';
import { DETECTIVE_PROP_JOIN } from './prop-joins';
import { propJoinContractSchema } from '../../src/domain/generation/prop-join';
import { DETECTIVE_SOURCE_PLACEMENT_RELEASE } from './source-placement-release';
import { authoredLocalPatchReturnContract,localPatchReturnRegion } from '../../src/domain/scene/local-patch-return-region';
import { validateSourceBodyGeometry } from '../../src/domain/scene/source-body-repair';
import { prepareSourceNeighborContract } from '../../src/domain/scene/local-patch-source-neighbors';
const immutable=<T>(v:T):T=>{if(v&&typeof v==='object'){for(const child of Object.values(v))immutable(child);Object.freeze(v);}return v;};

/** Prospective public authoring companion. The frozen scene13/source releases
 * remain its parent, never edited in place. Envelope size is not child scale:
 * pose, standing height, support, identity and all quality checks stay required. */
export const JOURNEY_WINDOW_RELEASE = 'journey-window-release/v1' as const;
export const JOURNEY_WINDOW_MANIFEST = immutable({
  version: JOURNEY_WINDOW_RELEASE,
  parentManifestSha256: SOURCE_BODY_REPAIR_MANIFEST.parentManifestSha256,
  entries: [
    { hideId: 'paris-detectives-hide-2', parent: { left:193,top:133,width:242,height:594 }, returned:{ left:193,top:85,width:242,height:642 }, behind:'a man\'s shoe and bicycle wheel' },
    { hideId: 'newyork-detectives-hide-2', parent: { left:130,top:280,width:290,height:340 }, returned:{ left:130,top:249,width:290,height:371 }, behind:'bench readers\' jeans and knees' },
    { hideId: 'giza-detectives-hide-2', parent: { left:118,top:208,width:232,height:390 }, returned:{ left:118,top:150,width:232,height:448 }, behind:'a standing man\'s jeans',
      wardrobeReplacement:{from:'for listening to the drum',to:'for playing with the wooden hoop'} },
  ],
} as const);
export const JOURNEY_WINDOW_MANIFEST_SHA256 = sourcePlacementSha256(JOURNEY_WINDOW_MANIFEST);
/** The target head/body still open wholly; no neighbouring head or protected
 * prop opens. Existing body and historical repair grants keep their old hash. */
export const JOURNEY_WINDOW_BODY_MANIFEST = immutable(sourceBodyManifestSchema.parse({ ...SOURCE_BODY_REPAIR_MANIFEST,
  entries: structuredClone(SOURCE_BODY_REPAIR_MANIFEST.entries).map(g=>g.hideId==='giza-detectives-hide-2' ? { ...g,
    returnRect:JOURNEY_WINDOW_MANIFEST.entries[2].returned,
    editableRects:[...g.editableRects,{left:130,top:162,width:196,height:164}],
  }:g),
}));
export const JOURNEY_WINDOW_BODY_SHA256 = sourcePlacementSha256(JOURNEY_WINDOW_BODY_MANIFEST);
export const JOURNEY_WINDOW_SLEEVE_RELEASE = 'journey-window-release/v2' as const;
export const JOURNEY_FOOTWEAR_RELEASE = 'journey-window-release/v3' as const;
export type JourneyWindowRelease = typeof JOURNEY_WINDOW_RELEASE | typeof JOURNEY_WINDOW_SLEEVE_RELEASE | typeof JOURNEY_FOOTWEAR_RELEASE;

// The original hoop player's sleeve reaches across the old mask at this edge.
// The reviewed addition is within the public return and clear of other people.
export const GIZA_HOOP_SLEEVE = Object.freeze({ left: 305, top: 332, width: 18, height: 21 });
export const JOURNEY_WINDOW_SLEEVE_BODY_MANIFEST = immutable(sourceBodyManifestSchema.parse({
  ...JOURNEY_WINDOW_BODY_MANIFEST,
  entries: JOURNEY_WINDOW_BODY_MANIFEST.entries.map(geometry => geometry.hideId === 'giza-detectives-hide-2'
    ? { ...geometry, editableRects: [...geometry.editableRects, GIZA_HOOP_SLEEVE] }
    : geometry),
}));
export const JOURNEY_WINDOW_SLEEVE_BODY_SHA256 = sourcePlacementSha256(JOURNEY_WINDOW_SLEEVE_BODY_MANIFEST);

// Fresh drafts only. The old paid-source repair retains its own exact geometry.
const hoopPlayer = JOURNEY_WINDOW_MANIFEST.entries[2];
const footwearReturn = { left: 94, top: 150, width: 256, height: 502 } as const;
export const JOURNEY_FOOTWEAR_MANIFEST = immutable({
  ...JOURNEY_WINDOW_MANIFEST, version: JOURNEY_FOOTWEAR_RELEASE,
  entries: JOURNEY_WINDOW_MANIFEST.entries.map(entry => entry.hideId === hoopPlayer.hideId
    ? { ...entry, returned: footwearReturn } : entry),
});
export const JOURNEY_FOOTWEAR_BODY = immutable(sourceBodyManifestSchema.parse({
  ...JOURNEY_WINDOW_SLEEVE_BODY_MANIFEST,
  entries: JOURNEY_WINDOW_SLEEVE_BODY_MANIFEST.entries.map(g => g.hideId === hoopPlayer.hideId ? {
    ...g, returnRect: footwearReturn,
    editableRects: [...g.editableRects, { left: 130, top: 540, width: 207, height: 76 }],
    // The thin stick runs from the fingers to the very top of the hoop.
    // The old rectangular protection for the green shoe kept part of the
    // stick even when the painter moved the hand. Keep the shoe contour only.
    editablePolygons: [...g.editablePolygons, [[158,386],[182,386],[123,516],[107,516]]],
    protectedRects: [
      { left: 90, top: 412, width: 50, height: 35 },
      { left: 90, top: 447, width: 46, height: 10 },
      { left: 90, top: 457, width: 41, height: 13 },
      { left: 275, top: 570, width: 67, height: 63 },
      // Follow the original hoop and the ribbon below it. A rectangular
      // margin across the floor used to restore source over the left toe.
      { left: 0, top: 516, width: 130, height: 8 },
      { left: 0, top: 524, width: 135, height: 8 },
      { left: 0, top: 532, width: 139, height: 8 },
      { left: 0, top: 540, width: 141, height: 25 },
      { left: 0, top: 565, width: 144, height: 25 },
      { left: 0, top: 590, width: 141, height: 21 },
      { left: 0, top: 611, width: 165, height: 4 },
      { left: 0, top: 615, width: 185, height: 153 },
    ],
    propDirections: "Keep the wooden hoop exactly in place. Draw one continuous thin stick from the new child's closed hand to the top of the hoop. If the hand cannot hold it naturally, remove the entire stick. Never leave a floating piece. Keep the ribbon, green player's shoe, kneeling child and orange runner intact. Draw both shoes completely on the sand.",
  } : g),
}));
export const JOURNEY_FOOTWEAR_SHA256 = sourcePlacementSha256(JOURNEY_FOOTWEAR_MANIFEST);
export const JOURNEY_FOOTWEAR_BODY_SHA256 = sourcePlacementSha256(JOURNEY_FOOTWEAR_BODY);
/** Same scooter anchor and protected upper pixels; only its exact return binding
 * changes. Its correction remains a candidate requiring ordinary fresh review. */
export const JOURNEY_WINDOW_PROP_JOIN=immutable(propJoinContractSchema.parse({...DETECTIVE_PROP_JOIN,returned:JOURNEY_WINDOW_MANIFEST.entries[0].returned}));

/** The scene validator also validates the prospective companion, not just its
 * historical parent. Never infer foreground or body permission from a model. */
export function assertJourneyWindowRelease(){
  const same=(a:unknown,b:unknown)=>sourcePlacementSha256(a)===sourcePlacementSha256(b);
  if(sourcePlacementSha256(JOURNEY_WINDOW_MANIFEST)!==JOURNEY_WINDOW_MANIFEST_SHA256
    ||sourcePlacementSha256(JOURNEY_WINDOW_BODY_MANIFEST)!==JOURNEY_WINDOW_BODY_SHA256
    ||sourcePlacementSha256(JOURNEY_WINDOW_SLEEVE_BODY_MANIFEST)!==JOURNEY_WINDOW_SLEEVE_BODY_SHA256
    ||!same(JOURNEY_WINDOW_PROP_JOIN,{...DETECTIVE_PROP_JOIN,returned:JOURNEY_WINDOW_MANIFEST.entries[0].returned}))throw Error('JOURNEY_WINDOWS: authoring digest changed');
  if(new Set(JOURNEY_WINDOW_MANIFEST.entries.map(e=>e.hideId)).size!==3)throw Error('JOURNEY_WINDOWS: exact three unique windows required');
  for(const g of [...JOURNEY_WINDOW_BODY_MANIFEST.entries, ...JOURNEY_WINDOW_SLEEVE_BODY_MANIFEST.entries, ...JOURNEY_FOOTWEAR_BODY.entries]){const entry=DETECTIVE_SOURCE_PLACEMENT_RELEASE.inventory.find(e=>e.hideId===g.hideId)!;
    const parent=authoredLocalPatchReturnContract({contentVersion:13,boardId:entry.boardId,hideId:entry.hideId,source:entry.source,
      crop:entry.effective.crop,child:entry.effective.child,authored:entry.effective.returnRect,
      sourcePlacement:{manifestSha256:JOURNEY_WINDOW_MANIFEST.parentManifestSha256,basePlacementSha256:entry.basePlacementSha256}});
    validateSourceBodyGeometry(g,parent,entry.sourceNeighbors!.contract.neighbors);
  }
  for(const change of JOURNEY_WINDOW_MANIFEST.entries){const entry=DETECTIVE_SOURCE_PLACEMENT_RELEASE.inventory.find(e=>e.hideId===change.hideId)!;
    const parent=SOURCE_BODY_REPAIR_MANIFEST.entries.find(e=>e.hideId===change.hideId)?.returnRect??entry.effective.returnRect,r=change.returned;
    if(!same(parent,change.parent)||r.left!==parent.left||r.width!==parent.width||r.top+r.height!==parent.top+parent.height||r.top>=parent.top||parent.top-r.top>64)
      throw Error('JOURNEY_WINDOWS: only the classified top strip can open');
    localPatchReturnRegion(entry.effective.crop,entry.effective.child,r);
    const context={boardId:entry.boardId,hideId:entry.hideId,source:entry.source,crop:entry.effective.crop,returnRect:r};
    if(!prepareSourceNeighborContract({...entry.sourceNeighbors!.contract,...context},context).ok)throw Error('JOURNEY_WINDOWS: original head crosses boundary');
  }
  return {version:JOURNEY_WINDOW_RELEASE,hides:27,changedWindows:3};
}
