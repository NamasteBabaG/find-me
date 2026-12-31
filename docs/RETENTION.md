# Retention — what lives how long

A photograph of a child is the most sensitive thing this product holds, and
it is held for one purpose: drawing the character. Everything below follows
from that. The clocks are in `src/services/retention.service.ts`
(`RETENTION_DAYS`); the policy runs from the cron tick about once an hour
(`runRetentionIfDue`) and writes a `retention:run` audit row with counts.

| Thing | Lives while | Then |
| --- | --- | --- |
| Original photo (`ORIGINAL_PHOTO`, private) | the game is being made | deleted when QA approves the game, unless the parent asked to keep it; deleted with the game |
| … on a draft nobody paid for | 7 days after the last edit | photo deleted, draft `CANCELLED` |
| … on a game QA sent back for a new photo | 30 days waiting | photo deleted; the game stays in `NEEDS_NEW_PHOTO` for a person to see |
| Identity sheet (`IDENTITY_SHEET`, private) | as long as its game | deleted with the game; a regeneration is drawn from it, so it cannot go earlier |
| Rejected renders (`REJECTED_PATCH`, private) | 14 days | deleted, and the ids that pointed at them stripped from the spot rows |
| Attempt evidence (`PATCH_EVIDENCE`, private): every render, every pass-two answer, the cut-out patch, the composite the judge saw and the exact judge wire images, accepted attempts included | 14 days | deleted, and the ids stripped from the ledger in the spot rows (`renderEvidenceIds` / `removeRenderEvidence`); game deletion removes them at once |
| Raw provider answers (`private:retained-purchase:v1:*`), which hold every drawing bought, and drawings QA turned down (`TARGET_SPRITE` listed only in `rejectedAssetIdsJson`) | the game is being made, and 14 days after delivery or refund | with `RETENTION_POLICY=v2` only (`retained-purchase-retention.ts`): the answer is replaced by a marker without a picture, so it can never be bought twice and keeps its date; the turned-down drawings are deleted. Character drafts nobody chose (sheet and avatar) go too, once every game of that child is finished. The bill stays in `WorldBudgetLedger` |
| Avatar sticker and hiding-spot patches (`GAME`) | as long as the game | deleted with the game (`deleteGame`) |
| A game stuck in `GENERATION_FAILED` | 7 days of the cron retrying | moved to `MANUAL_REVIEW`; nothing deleted |
| Checkout screen count (`checkout:*` audit rows) | indefinitely | tied to no game, order or account; holds the day, the step and a reason code (see `docs/CHECKOUT_STEPS.md`) |
| Photo of a refunded game (*) | 14 days after the refund | deleted, unless another live game uses it |
| Child's name and age, gift text (*) | until every game made from them is a closed unpaid draft or deleted | cleared; a cancelled draft that ever opened an order is left alone |
| Expired login links and sessions (*) | 30 days after expiry | deleted |
| Audit log | indefinitely | contains ids and reasons, never a picture, a name or an address |

(*) Runs only with `RETENTION_POLICY=v2` (`src/services/personal-details-retention.ts`), because the first run also
reaches rows stored before the rule existed. Set it only with the owner's approval, together with the privacy page
text that describes it.

What the policy does not cover, on purpose: backups of the database (the
hosting provider's retention applies; the picture bytes live in the `db`
storage provider today, so they are inside those backups), and the image
model's own data controls, which are an account setting at the provider and
are not verified by code. Both belong in the privacy policy as facts, not
promises.

Deleting user data is never part of a test: the retention tests run on a
temporary SQLite database seeded for the purpose.
