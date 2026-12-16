# Detective spare placements, v1

The default is `LOCAL_PATCH_SPARE_SPOTS=off`. Setting it to `v1` authorizes an
optional placement only in a qualifying new Detective draft before the photo.
The draft and its Journey checkout bind the exact placement digest. Reopening
a draft or changing the flag cannot add, change or remove its contract.
Kingdom, historical families and all other spots retain their original recipes.

## Counting

Use `AuditLog.action = 'local-patch:hide-decision/v1'` for new decisions.
The Game entity groups the rows. Metadata has no photograph, prompt, personal
details or judge prose. The geometry version hashes the scene version and the
resolved authored placement. `phase` distinguishes a paint, a diagnosis, a
repair and its review. `attempt` counts ordinary paints and `cycle` separately
identifies a self-repair. Count visual refusals on review decisions. Exclude
unresolved technical faults, repeated readings of a purchase, or a composite
of the same paint from the count of independent refused paints.

For costs expand `charges`, deduplicate by game and request key, then sum
micro-USD. A shared assessment can appear on multiple decisions. A null
charge is unresolved. The ledger remains authoritative, including for any
interruption before a decision was saved. Deletion clears the audit metadata.

## What changed from the proposal

* The first pilot is deliberately narrow. Require two independent MEDIUM
  refusals with a located crop-boundary defect (clipped crown or severe seam),
  no unrelated failed check, and four settled, conflict-free purchases.
  The two edges can differ. A general likeness, age or provider failure does
  not establish that changing the location will help.
* Freeze the first refusal when paint two starts. Save the choice in the
  second review transaction under the game's existing worker fence. This
  prevents a restart or a simultaneous wave from reusing the primary after
  the choice. Only the ordinary third purchase is eligible. A delayed worker
  resumes its own key. No extra attempt, budget increase or imported approval.
* Paris hide-1 moves from a crouch to a fully visible standing placement by
  the tulips. The crop is clear of both siblings. The primary and spare
  are alternatives for one easy mission. The passport's protected crop
  follows the replacement. The postcard still depicts its independent hide-3.

## Offline authoring

Run `npx tsx scripts/contract-matrix.ts --spares-v13` and
`npx tsx scripts/prepare-boards.ts audit paris --spares-v13`.
Each produces separate crop panels for the three serial appearances in all
four layouts (original or revised windows, primary or spare). Cyan marks the
editable mask, orange the return, and pink the registered heads. Also run
`npm run scenes:validate` and `npm run adventures:validate`.

The synthetic test exercises the real placement, review, ledger and publication
checks. It cannot establish likeness or visual quality. A separately authorized
QA check would use a synthetic identity, the original Paris v13 art, only one
Sunburst edit of the flower placement, then one fresh MEDIUM assessment.
Check the full silhouette, feet, scale, neighboring faces, tap and both hints.
Allow no repaint, re-ask or automatic top-up. Admission reserves $0.15 plus
$0.25 for review. These are application allowances. Provider billing remains usage-based.
